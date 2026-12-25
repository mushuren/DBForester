import type { OperationStatus } from "../../../shared/operations";
import { commandClassification } from "../../../shared/command-permissions";
import { applicationCategory, diagnostic, isCategory, mongoCategory, type Diagnostic } from "../../../shared/diagnostics";
import { ApiError, errorText } from "./api";
import { resultOutcome, scalarText } from "./json";

/** A small, copy-safe snapshot. Never keep the request, exception or server document here. */
export interface Feedback {
  info?: Diagnostic;
  outcome?: string;
  code?: string;
  command?: string;
  operationId?: string;
  at: number;
}

export function operationKey(value:unknown) {
  return typeof value==="string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value) ? value : undefined;
}

const commands = new Set(["commit", "abort", "next", "close", "close_cursor", "refresh", "hello", "buildInfo", "gridfs.upload", "gridfs.delete"]);
export function feedbackFor(error: unknown, command?: string, at = Date.now()): Feedback | undefined {
  const api = error instanceof ApiError ? error : undefined;
  if (!api && !(error instanceof TypeError && /failed to fetch|networkerror|load failed/i.test(error.message))) return;
  const data = api?.details as {operation_id?:unknown; error?:{diagnostic?:Diagnostic;details?:{code?:number}}} | undefined;
  const outcome = resultOutcome(data);
  const code = typeof api?.code === "string" && /^[A-Z][A-Z_0-9]{1,64}$/.test(api.code) ? api.code : undefined;
  const operationId=operationKey(data?.operation_id);
  const raw = data?.error?.diagnostic;
  const mongoCode = raw?.mongo_code ?? (code === "MONGODB_ERROR" ? data?.error?.details?.code : undefined);
  const category = isCategory(raw?.category) ? raw.category : applicationCategory(code) ??
    (outcome === "unknown" ? "receipt" : outcome === "partial" ? "batch" :
      code === "MONGODB_ERROR" ? mongoCategory(mongoCode) : !api || !api.status ? "service" : undefined);
  return {
    info:category ? diagnostic(category,outcome,mongoCode) : undefined, outcome, code, operationId, at,
    command:safeCommand(command),
  };
}

/** A failed getMore cannot establish the outcome of the original bulk write. */
export function continuationFeedback(error:unknown, originalId?:string):Feedback|undefined {
  const info=feedbackFor(error,"next");
  const operationId=operationKey(originalId);
  if (!operationId || info?.operationId===operationId && info.outcome==="unknown") return info;
  return {
    operationId, command:"next", outcome:"unknown", at:Date.now(), code:info?.code,
    info:diagnostic(info?.info?.category ?? "receipt","unknown",info?.info?.mongo_code),
  };
}

export function receiptFeedback(response:unknown, command?:string):Feedback|undefined {
  const outcome=resultOutcome(response);
  const operationId=operationKey((response as {operation_id?:unknown}|null)?.operation_id);
  if (!operationId && !outcome) return;
  return {operationId,command:safeCommand(command),outcome,at:Date.now()};
}

function safeCommand(command?:string) {
  return command && (commands.has(command) || commandClassification(command)) ? command : undefined;
}

export function recordFeedback(record:OperationStatus):Feedback|undefined {
  if (!["unknown","failed","partial"].includes(record.state)) return;
  const code=record.code && /^[A-Z][A-Z_0-9]{1,64}$/.test(record.code)?record.code:undefined;
  const category=isCategory(record.category) ? record.category : applicationCategory(code) ??
    (record.mongo_code!==undefined ? mongoCategory(record.mongo_code) : record.state==="partial" ? "batch" : undefined);
  return {operationId:operationKey(record.operation_id),command:safeCommand(record.command),code,
    info:category ? diagnostic(category,record.state,record.mongo_code) : undefined,
    outcome:record.state,at:(record.recorded_at??record.created_at)*1000};
}

export function failureSnapshot(error:unknown,command?:string) {
  const feedback=feedbackFor(error,command);
  return {error:feedback?.info?.reason || errorText(error),feedback};
}

/** Only show counts confirmed for the whole operation, keeping unreported items distinct. */
export function operationSummary(counts:Record<string,unknown>) {
  const labels:Record<string,string>={total:"本次共",succeeded:"成功",failed:"失败",unattempted:"未执行",unknown:"结果未确认",unreported:"未返回明细"};
  const parts:string[]=[];
  for(const [key,label] of Object.entries(labels)) {
    const value=scalarText(counts[key]);
    if(/^\d+$/.test(value))parts.push(label+" "+value+" 项");
  }
  return parts.length?parts.join("，")+"。":undefined;
}

export function technicalDetails(item: Feedback) {
  return [
    item.code && "错误码  " + item.code,
    item.info?.mongo_code !== undefined && "MongoDB 代码  " + item.info.mongo_code,
    item.command && "操作命令  " + item.command,
    item.operationId && "操作编号  " + item.operationId,
    "发生时间  " + new Date(item.at).toLocaleString(),
  ].filter(Boolean).join("\n");
}

export function failureTitle(outcome?: string, title?: string, command?: string) {
  if (outcome === "unknown") return command === "commit" || command === "commitTransaction" ? "事务提交结果待核对" :
    command === "abort" || command === "abortTransaction" ? "事务回滚结果待核对" : "写入结果待核对";
  if (outcome === "partial") return "批量操作部分完成";
  if (title) return title;
  switch (command) {
    case "insert": return "文档插入失败";
    case "update": return "文档更新失败";
    case "delete": return "文档删除失败";
    case "find": return "查询失败";
    case "commit": case "commitTransaction": return "事务提交失败";
    case "abort": case "abortTransaction": return "事务回滚失败";
    case "next": case "getMore": return "读取下一批失败";
    default: return "操作未完成";
  }
}
