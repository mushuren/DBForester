import { CopyOutlined,DownloadOutlined,PlayCircleOutlined } from '@ant-design/icons';
import { Alert,App,Button,Card,Empty,Space,Table,Tag,Typography } from 'antd';
import { lazy,memo,Suspense,useEffect,useMemo,useRef,useState,type ReactNode } from 'react';
import { pretty } from '../api/api';
import { operationSummary, type Feedback } from '../api/feedback';
import { diagnostic, mongoCategory } from '../../../shared/diagnostics';
import { FailureAlert, TechnicalDetails, ViewOperations } from './FailureAlert';
export { ViewOperations } from './FailureAlert';
import { useConnectionContexts } from '../workspace/contexts';
import { canReadCursor,resultOutcome,scalarText,truncatedErrors,writeConcernRows,writeErrorRows } from '../api/json';
import type { Connection,JsonObject } from '../types';
import { usePageActive,usePageLeave,useVisibleValue } from '../workspace/activity';
import { enqueueEditor } from '../workspace/editorQueue';
import { hasCredentialDraft } from '../workspace/pageActivity';
export { JsonPreview, JsonSnippet, JsonText } from './JsonPreview';
let editorModule:ReturnType<typeof importEditor>|undefined;
function importEditor(){return import('./JsonEditor');}
const loadEditor=()=>editorModule??=importEditor();
const LazyJsonEditor = lazy(loadEditor);
export function JsonEditor(props: import('./JsonEditor').EditorProps) {
 const pageActive=usePageActive(),active=pageActive&&props.active!==false,[created,setCreated]=useState(false),[generation,setGeneration]=useState(0);
 const frozen=useRef(props);if(active)frozen.current=props;
 usePageLeave(()=>{
  if(!props.readOnly&&hasCredentialDraft(props.value)){
   const empty=props.value.trimStart().startsWith('[')?'[]':'{}';
   props.onChange?.(empty);frozen.current={...props,value:empty};setCreated(false);setGeneration(v=>v+1);
  }
 });
 useEffect(()=>{
  if(!active||created)return;
  let cancelled=false,remove=()=>{};
  void loadEditor().then(()=>{if(!cancelled)remove=enqueueEditor(()=>setCreated(true));});
  return()=>{cancelled=true;remove();};
 },[active,created]);
 const fallback=<div className="json-editor editor-loading" style={{height:props.fill?'100%':Math.min(props.height||180,244)}}>加载 JSON 编辑器…</div>;
 return created?<Suspense fallback={fallback}><LazyJsonEditor key={generation} {...frozen.current} active={active}/></Suspense>:fallback;
}
export function PageHeading({ title, extra, refreshing }: { title: string; extra?: ReactNode; refreshing?:boolean }) {
 return <div className="page-heading"><div><Typography.Title level={2}>{title}</Typography.Title></div><Space wrap>{refreshing&&<Typography.Text type="secondary" role="status">刷新中…</Typography.Text>}{extra}</Space></div>;
}
export function WriteNotice({error,feedback,outcome,result,action}:{error:string;feedback?:Feedback;outcome?:string;result:unknown;action?:ReactNode}) {
 const pending=outcome==='pending'&&(result as JsonObject|undefined)?.background===true;
 if(pending)return <Alert type="info" showIcon message="已转入后台，请勿重复提交。" action={<ViewOperations id={feedback?.operationId}/>}/>;
 return error?<FailureAlert error={error} action={action} feedback={feedback} outcome={outcome}/>:null;
}
function ResultContents({ result, error, action, feedback, loading, contextId, onNext, onClose, outcome:explicitOutcome, writeErrors, active = true }: { result: unknown; error?: string; action?:ReactNode; feedback?: Feedback; loading?: boolean; contextId?:string; onNext?:()=>void; onClose?:()=>void; outcome?:string; writeErrors?:JsonObject[]; active?:boolean }) {
 const { message } = App.useApp();
 const failures=useRef<HTMLDivElement>(null);
  const text=useMemo(()=>pretty(result),[result]);
 const row=result&&typeof result==='object'?result as JsonObject:{};
 const context=useConnectionContexts()?.contexts.find(c=>c.id===contextId);
 const cursorResult=canReadCursor(row,contextId,context && context.state==='active' && context.cursor_open);
 const outcome=explicitOutcome||(!error?resultOutcome(result):feedback?.outcome);
 const labels:Record<string,{label:string;color:string;type:'success'|'warning'|'error'|'info';detail:string}>={
  pending:row.background===true
    ? {label:'已转入后台',color:'blue',type:'info',detail:'请在操作记录中查看原操作的进度和结果，勿重复提交。'}
    : {label:'结果尚未读完',color:'blue',type:'info',detail:'仍有执行结果待读取。请继续读取下一批，当前页面不能代表整批操作已全部成功。'},
  partial:{label:'批量操作部分完成',color:'orange',type:'warning',detail:'请查看失败明细，仅处理确认失败或未执行的项目，勿重复提交整批操作。'},
  unknown:{label:'写入结果待核对',color:'orange',type:'warning',detail:'请先核对目标数据，勿重复提交。'},
  succeeded:{label:'已确认完成',color:'green',type:'success',detail:'执行结果已读取完成。'},
  failed:{label:'执行失败',color:'red',type:'error',detail:'本次操作未成功完成。'}
 };
 const state=outcome?labels[outcome]:undefined;
 const counts=row.total_counts&&typeof row.total_counts==='object'?row.total_counts as JsonObject:undefined;
 const operations=row.operationCounts && typeof row.operationCounts==='object' ? row.operationCounts as JsonObject : undefined;
 const errors=writeErrors??writeErrorRows(result);
 const concernErrors=writeConcernRows(result);
 const truncation=truncatedErrors(row,errors.length);
 const detailsLink=errors.length>1||outcome==='partial'&&errors.length>0
   ? <Button size="small" onClick={()=>{failures.current?.focus();failures.current?.scrollIntoView({block:'nearest'});}}>查看失败明细</Button> : null;
 const errorActions=action||detailsLink?<>{action}{detailsLink}</>:undefined;
 function download() { const url=URL.createObjectURL(new Blob([text],{type:'application/json'}));const link=document.createElement('a');link.href=url;link.download='mongodb-result.json';link.click();URL.revokeObjectURL(url); }
 return <Card className="result-card" title={<Space>执行结果{state&&!error&&<Tag color={state.color}>{state.label}</Tag>}</Space>} loading={loading} extra={result!==undefined&&<Space wrap>{cursorResult&&<><Button size="small" onClick={onNext}>读取下一批</Button>{onClose&&<Button size="small" onClick={onClose}>关闭游标</Button>}</>}<Button size="small" icon={<CopyOutlined/>} onClick={()=>navigator.clipboard.writeText(text).then(()=>message.success('已复制')).catch(()=>message.error('浏览器未允许复制'))}>复制</Button><Button size="small" icon={<DownloadOutlined/>} onClick={download}>下载 EJSON</Button></Space>}>
 {state&&!error&&<Alert showIcon type={state.type} message={state.label} description={<>
   <div>{state.detail}</div>
   {counts&&<div>已读取结果 {scalarText(counts.reported)} 项。{row.errors_only===true?'当前只返回错误明细。':''}</div>}
   {outcome==='partial'&&row.has_more===true&&<div>仍有结果待读取，当前仅统计已返回的项目。</div>}
   <Space wrap className="feedback-actions">
     {(row.background===true||outcome==='unknown'||outcome==='partial')&&<ViewOperations id={feedback?.operationId} verify={outcome==='unknown'}/>}
     {detailsLink}
   </Space>
   {feedback&&(outcome==='partial'||outcome==='unknown')&&<TechnicalDetails feedback={feedback}/>}
 </>} style={{marginBottom:16}}/>}
 {error&&<FailureAlert error={error} action={errorActions} feedback={feedback} outcome={outcome}/>}
 {contextId&&<Typography.Paragraph type="secondary">上下文 ID：<Typography.Text code copyable>{contextId}</Typography.Text></Typography.Paragraph>}
 {operations&&<Typography.Paragraph>{operationSummary(operations)}</Typography.Paragraph>}
 {truncation&&<Alert type="warning" showIcon message={truncation.missing!==undefined
   ? '错误明细已截断。失败共 '+truncation.total+' 项，已收到 '+truncation.received+' 条明细，缺少 '+truncation.missing+' 条。'
   : '错误明细已截断。已收到 '+truncation.received+' 条明细，失败总数未知。'} style={{margin:'16px 0'}}/>}
 {errors.length>0&&<div className="write-error-list" ref={failures} tabIndex={-1}>
   <Typography.Title level={5}>已读取的失败项目 · {errors.length}</Typography.Title>
   <Table size="small" rowKey={(r,i)=>(r.idx??r.index)===undefined?String(i):scalarText(r.idx??r.index)}
     dataSource={errors} pagination={{defaultPageSize:5,showSizeChanger:true,showTotal:(_,range)=>'本页第 '+range[0]+'–'+range[1]+' 条明细'}}
     columns={[
       {title:'索引（从 0 起）',width:152,render:(_,r)=>scalarText(r.idx??r.index)},
       {title:'错误码',dataIndex:'code',width:92,render:scalarText},
       {title:'原因与处理建议',render:(_,r)=>{
         const info=diagnostic(mongoCategory(Number(scalarText(r.code))));
         return <div>{info.reason}{info.hint}</div>;
       }},
     ]}/>
 </div>}
 {concernErrors.length>0&&<Alert type="warning" showIcon message="写入确认未满足"
   description={concernErrors.map((item,i)=><div key={i}>错误码 {scalarText(item.code)}，请核对原操作的实际结果。</div>)}
   style={{margin:'16px 0'}}/>}
 {result===undefined?!error&&!state&&<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="执行操作后，结果会显示在这里"/>:<JsonEditor label="执行结果" value={text} readOnly active={active}/>}
 </Card>;
}
const MemoResultContents=memo(ResultContents);
export function ResultView(props:Parameters<typeof ResultContents>[0]) {return <MemoResultContents {...useVisibleValue(props)}/>;}
export function RoleTag({role}:{role?:string}) { return <Tag color={role==='admin'?'green':role==='editor'?'blue':'default'}>{role==='admin'?'连接管理员':role==='editor'?'数据编辑':'只读'}</Tag>; }
export function RunButton({onClick,loading,disabled,children='执行'}:{onClick:()=>void;loading?:boolean;disabled?:boolean;children?:ReactNode}) { return <Button type="primary" icon={<PlayCircleOutlined/>} onClick={onClick} loading={loading} disabled={disabled}>{children}</Button>; }
export function PermissionNote({connection,admin=false}:{connection:Connection;admin?:boolean}) { return ((admin && connection.role!=='admin') || connection.read_only) ? <Alert showIcon type="info" message={connection.read_only?'此连接启用了只读保护，变更操作不可用。':'此区域的变更操作需要连接管理员权限。'} style={{marginBottom:16}}/> : null; }
