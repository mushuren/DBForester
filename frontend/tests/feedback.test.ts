import assert from "node:assert/strict";
import test from "node:test";
import { ApiError } from "../../src/web/shared/api/api";
import { ReadCache } from "../../src/web/shared/api/readCache";
import { parseJson } from "../../src/web/shared/api/json";
import { continuationFeedback, failureTitle, feedbackFor, operationSummary, receiptFeedback, recordFeedback, technicalDetails } from "../../src/web/shared/api/feedback";

test("UX-013 copy-safe diagnostics use the original command, not arbitrary strings, keys or documents",()=>{
  const id="e9553c35-013f-482b-87bd-8a3db7206153";
  const e=new ApiError("private",422,{operation_id:id,outcome:"failed",error:{
    code:"WRITE_INCOMPLETE",diagnostic:{category:"duplicate",mongo_code:11000,reason:"private",hint:"private"},
    details:{keyValue:{name:"private"}}}});
  const item=feedbackFor(e,"insert",1)!;
  assert.match(item.info!.reason,/唯一索引/);
  assert.match(technicalDetails(item),/11000[\s\S]*insert[\s\S]*e9553c35/);
  assert.doesNotMatch(JSON.stringify(feedbackFor(e,"private")),/private/);
  assert.equal(failureTitle(item.outcome,undefined,item.command),"文档插入失败");
  assert.equal(feedbackFor(new Error("private")),undefined);
});

test("UX-013 preserve uncertainty, distinguish failed read and lost receipt and handle old error bodies",()=>{
  const lost=feedbackFor(new ApiError("lost",0,{outcome:"unknown"}),"commit")!;
  assert.match(failureTitle(lost.outcome,"执行失败",lost.command),/事务提交结果待核对/);
  assert.match(lost.info!.hint,/核对/);
  assert.equal(feedbackFor(new TypeError("Failed to fetch"))!.info?.category,"service");
  assert.equal(feedbackFor(new ApiError("legacy",503,{error:{code:"MONGODB_ERROR",details:{code:121}}}))!.info?.category,"validation");
  assert.equal(failureTitle("partial","写入失败"),"批量操作部分完成");
});

test("UX-013 a failed metadata refresh retains the last data and safe diagnosis until recovery",async()=>{
  let attempt=0;
  const cache=new ReadCache(async()=>{
    if(++attempt===2)throw new ApiError("private",503,{error:{code:"MONGODB_ERROR",details:{code:26,keyValue:"private"}}});
    return attempt;
  });
  const read=()=>cache.ensure("a","/stats",0);
  await read();await read();
  const stale=cache.snapshot("a","/stats");
  assert.equal(stale.data,1);
  assert.equal(stale.feedback?.info?.mongo_code,26);
  assert.doesNotMatch(JSON.stringify(stale),/private/);
  await read();
  assert.equal(cache.snapshot("a","/stats").feedback,undefined);
  assert.equal(cache.snapshot("a","/stats").data,3);
});

test("UX-013 JSON syntax locations are one-based and do not echo the invalid input",()=>{
  assert.throws(()=>parseJson('{\r\n  "a":true,\r\n  private:value}',"查询条件"),(e:Error)=>{
    assert.match(e.message,/查询条件.*第 3 行，第 3 列/);
    assert.doesNotMatch(e.message,/private|value/);
    return true;
  });
});

test("UX-013 the original receipt ID stays linked to pending and duplicate operations",()=>{
  const id="3921f4e0-43e1-47ec-bc64-21d53e36decd";
  assert.equal(receiptFeedback({operation_id:id,outcome:"pending",background:true},"insert")?.operationId,id);
  const blocked=feedbackFor(new ApiError("private",409,{outcome:"unknown",operation_id:id,error:{code:"OPERATION_EXISTS"}}),"commit");
  assert.equal(blocked?.operationId,id);
  assert.match(blocked!.info!.reason,/没有重复执行/);
  const legacy={operation_id:id,state:"failed",command:"private",created_at:1,updated_at:2,
    code:"QUEUE_TIMEOUT",database:"private",needs_attention:false,resolved:false} as const;
  const details=recordFeedback(legacy)!;
  assert.match(details.info!.reason,/操作未发送/);
  assert.doesNotMatch(technicalDetails(details),/private/);
  assert.equal(recordFeedback({...legacy,code:"WRITE_INCOMPLETE",category:"duplicate",mongo_code:11000})!.info!.mongo_code,11000);
  assert.equal(recordFeedback({...legacy,state:"succeeded"}),undefined);
  assert.equal(receiptFeedback({operation_id:"secret"}),undefined);
});

test("UX-013 distinguish unreported successes from zero, unexecuted and uncertain items",()=>{
  assert.equal(operationSummary({total:3,succeeded:1,failed:1,unattempted:1}),"本次共 3 项，成功 1 项，失败 1 项，未执行 1 项。");
  assert.equal(operationSummary({total:4,failed:1,unreported:3}),"本次共 4 项，失败 1 项，未返回明细 3 项。");
  assert.equal(operationSummary({unknown:{$numberInt:"4"},succeeded:"private"}),"结果未确认 4 项。");
});

test("UX-013 a proxy or expired cursor cannot misreport the original bulk write as failed",()=>{
  const id="3921f4e0-43e1-47ec-bc64-21d53e36decd";
  const expired=new ApiError("private",410,{outcome:"failed",error:{code:"CONTEXT_EXPIRED"}});
  for(const issue of [new ApiError("private",504,null),new TypeError("Failed to fetch"),expired]) {
    const feedback=continuationFeedback(issue,id)!;
    assert.equal(feedback.operationId,id);
    assert.equal(feedback.outcome,"unknown");
    assert.match(feedback.info!.hint,/核对/);
    assert.doesNotMatch(JSON.stringify(feedback),/private/);
  }
  assert.equal(continuationFeedback(expired)?.outcome,"failed");
});
