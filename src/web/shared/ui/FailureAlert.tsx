import { Alert, Button, Space, Typography } from "antd";
import { useState, type ReactNode } from "react";
import { showOperationsEvent } from "../api/api";
import { failureTitle, technicalDetails, type Feedback } from "../api/feedback";

/** Pass only local validation messages for the active editor, never a remote error string. */
export function useErrorLocation(error?:string,reveal?:()=>void) {
  const [revision,setRevision]=useState(0);
  const diagnostic=error && /第 \d+ 行，第 \d+ 列/.test(error) ? error : undefined;
  return {
    editor:diagnostic ? {diagnostic,diagnosticRevision:revision} : {},
    action:diagnostic && <Button size="small" onClick={()=>{reveal?.();setRevision(n=>n+1);}}>定位错误</Button>,
  };
}

export function ViewOperations({id,verify=false}: {id?:string;verify?:boolean}) {
  function show(check:boolean) {
    window.dispatchEvent(new CustomEvent(showOperationsEvent,{detail:{id,check}}));
  }
  return <Space wrap>
    <Button size="small" onClick={()=>show(false)}>查看操作记录</Button>
    {id&&verify&&<Button size="small" onClick={()=>show(true)}>核对结果</Button>}
  </Space>;
}

/** Only a read may be repeated here. Mutations always keep their own confirmation flow. */
export function ReadFailure({query,title,retry = query.reload}:{
  query:{error:string;feedback?:Feedback;data?:unknown;reload:()=>void};title:string;retry?:()=>void;
}) {
  return query.error ? <FailureAlert title={title} error={query.error} feedback={query.feedback}
    action={<Button size="small" onClick={retry}>重新加载</Button>}>
    {query.data!==undefined && <div>当前显示上次加载的内容。</div>}
  </FailureAlert> : null;
}
export function TechnicalDetails({feedback}:{feedback:Feedback}) {
  const text = technicalDetails(feedback);
  const copy=feedback.info ? feedback.info.reason+"\n"+text : text;
  return <details className="technical-details">
    <summary>技术详情</summary>
    <Typography.Paragraph copyable={{text:copy,tooltips:["复制诊断信息","已复制"]}}>{text}</Typography.Paragraph>
  </details>;
}
export function FailureAlert({error,feedback,title,outcome = feedback?.outcome,action,children,reviewHint}:{
  error?:string;feedback?:Feedback;title?:string;outcome?:string;action?:ReactNode;children?:ReactNode;reviewHint?:string;
}) {
  const review=outcome==="unknown" || outcome==="partial";
  const info=feedback?.info;
  return <Alert className="operation-feedback" type={review || reviewHint?"warning":"error"} showIcon
    message={feedback?.code==="OPERATION_EXISTS"?"已拦截重复提交":failureTitle(outcome,title,feedback?.command)}
    description={<>
      <div>{info?.reason || error}</div>
      {info?.hint && <div>{info.hint}</div>}
      {reviewHint && <div>{reviewHint}</div>}
      {children}
      {(review || action) && <Space wrap className="feedback-actions">
        {review && <ViewOperations id={feedback?.operationId} verify={outcome==="unknown"&&feedback?.code!=="OPERATION_EXISTS"}/>}
        {action}
      </Space>}
      {feedback && <TechnicalDetails feedback={feedback}/>}
    </>}/>;
}
