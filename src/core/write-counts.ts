import type { Document } from "mongodb";
import { diagnostic, mongoCategory } from "../shared/diagnostics.js";
import { mongoCode } from "./errors.js";

/** Count operations by position. A matched/modified document count is not an operation count. */
export function classicCounts(command:Document, result:Document, errors:Document[]) {
  const batch=command.insert ? command.documents : command.update ? command.updates : command.delete ? command.deletes : undefined;
  if (!Array.isArray(batch) || !batch.length || !errors.length) return;
  const total=batch.length, failed=errors.length, ordered=command.ordered!==false;
  const indices=errors.map(e=>e.index==null ? NaN : Number(e.index));
  if ((ordered && failed!==1) || new Set(indices).size!==failed ||
      !indices.every(i=>Number.isSafeInteger(i) && i>=0 && i<total)) return;
  const unattempted=ordered ? total-indices[0]-1 : 0;
  const succeeded=total-failed-unattempted;
  if (command.insert && (result.n==null || Number(result.n)!==succeeded)) return;
  // A failed multi-update / multi-delete can have changed some documents.
  if (indices.some(i=>batch[i]?.multi || command.delete && Number(batch[i]?.limit)!==1)) return;
  return {total,succeeded,failed,unattempted};
}

/** Kept only for the cursor lifetime. No command, business document or raw error is retained. */
export class BulkProgress {
  private readonly seen: Uint8Array;
  private readonly ordered:boolean;
  private readonly errorsOnly:boolean;
  private firstFailure?:number;
  private greatest=-1;
  private successes=0;
  private failures=0;
  private uncertain=false;

  constructor(command:Document) {
    this.seen=new Uint8Array(Array.isArray(command.ops) ? command.ops.length : 0);
    this.ordered=command.ordered!==false;
    this.errorsOnly=command.errorsOnly===true;
  }

  private summary(complete:boolean) {
    const total=this.seen.length;
    const reported=this.successes+this.failures;
    const unattempted=this.ordered && this.firstFailure!==undefined && this.greatest===this.firstFailure
      && !this.uncertain ? total-this.firstFailure-1 : 0;
    const remaining=Math.max(0,total-reported-unattempted);
    if (complete && !this.errorsOnly && remaining>0) this.uncertain=true;
    return {
      total_counts:{reported,succeeded:this.successes,failed:this.failures},
      operationCounts:{
        total,reported,failed:this.failures,unattempted,
        ...(this.errorsOnly ? {} : {succeeded:this.successes}),
        ...(remaining ? this.errorsOnly && complete && !this.uncertain ? {unreported:remaining} : {unknown:remaining} : {}),
      },
      errors_only:this.errorsOnly,
    };
  }

  interrupt(buffered:Document[] = []) {
    // next() may fail after earlier results in this page have already been read.
    // Keep their positions and sanitized failures. Never return buffered success documents.
    if (buffered.length) this.page(buffered,true);
    this.uncertain=true;
    const writeErrors=buffered.filter(item=>item.ok===0).map(({idx,code,errmsg})=>({index:idx,code,errmsg}));
    return {redacted:true, ...this.summary(false), ...(writeErrors.length ? {writeErrors} : {})};
  }

  page(documents:Document[],hasMore:boolean) {
    let succeeded=0,failed=0;
    for (const [position,row] of documents.entries()) {
      const ok=row.ok==null?NaN:Number(row.ok);
      const idx=row.idx==null?NaN:Number(row.idx);
      const valid=Number.isSafeInteger(idx) && idx>=0 && idx<this.seen.length;
      if (ok!==1) {
        const code=mongoCode(row.code);
        documents[position]={ok:ok===0?0:undefined,idx:valid?idx:undefined,code,errmsg:diagnostic(mongoCategory(code)).reason};
      }
      if (!valid || this.seen[idx] || (ok!==0 && ok!==1) || (ok===1 && this.errorsOnly)) {
        this.uncertain=true;
        continue;
      }
      this.seen[idx]=1;
      this.greatest=Math.max(idx,this.greatest);
      if (ok===1) succeeded++;
      else { failed++; this.firstFailure??=idx; }
    }
    this.successes+=succeeded;
    this.failures+=failed;
    if (this.ordered && this.firstFailure!==undefined &&
        (this.failures>1 || this.greatest>this.firstFailure)) this.uncertain=true;
    const summary=this.summary(!hasMore);
    const outcome=this.uncertain ? "unknown" : this.failures ? "partial" : hasMore ? "pending" : "succeeded";
    return {
      outcome,...summary,
      page_counts:{reported:documents.length,succeeded,failed},
      counts_scope:"returned_cursor_items",
      results_complete:!hasMore && !this.uncertain,
      notice:"数量仅统计返回的游标项目，errorsOnly 模式不返回成功项目。",
    };
  }
}
