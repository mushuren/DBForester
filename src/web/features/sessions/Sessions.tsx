import { ConnectionTarget } from '../../shared/ui/ConnectionTarget';
import { FailureAlert, useErrorLocation } from '../../shared/ui/FailureAlert';
import { useReview } from '../../shared/ui/TargetInput';
import { transactionReview } from '../../../shared/confirmation';
import { usePendingEdit,usePendingReview,useCommandEditKind } from '../../shared/workspace/pendingEdits';
import { Alert,App,Button,Card,Input,Select,Space,Table,Tag,Typography } from 'antd';
import { useState } from 'react';
import { blocked as restriction, relatedTargets } from '../../../shared/permissions';
import { aggregateRule } from '../../../shared/aggregate-permissions';
import { usePermissions } from '../../shared/workspace/usePermissions';
import { useDeployment } from '../../shared/workspace/useDeployment';
import { AccessButton, AccessHint } from '../../shared/ui/AccessButton';
import { errorText,parseJson,pretty } from '../../shared/api/api';
import type { ContextStatus,Workspace } from '../../shared/types';
import { JsonEditor,PageHeading,ResultView,RunButton } from '../../shared/ui/components';
import { useJsonDraft } from '../../shared/workspace/activity';
import { useDraftState } from '../../shared/workspace/draftState';
import { ContextSelector,contextKindLabels,useConnectionContexts } from '../../shared/workspace/contexts';
import { useCommand } from '../../shared/workspace/useCommand';

export default function Sessions({connection,database,collection}:Workspace){
 const ask=useReview(JSON.stringify([connection.id,connection.updated_at,connection.role,connection.read_only])), {message}=App.useApp(), manager=useConnectionContexts();
 const [kind,setKind]=useDraftState<ContextStatus['kind']>('kind','session',{dirty:false});
 const selected=manager?.selected||'',setSelected=(id:string)=>manager?.select(id,database);
 const target=selected?manager?.targetDatabase||database:database,setTarget=(value:string)=>manager?.setTarget(value);
 const [pipeline,setPipeline]=useJsonDraft('pipeline','[]');
 const [text,setText,,textField]=useJsonDraft('command',pretty({find:collection||'<集合名称>',filter:{},limit:10}));
 const [inputError,setInputError]=useState('');
 const location=useErrorLocation(inputError);
 const cmd=useCommand(connection),contexts=manager?.contexts??[];
 const current=contexts.find(c=>c.id===selected),expired=current?.state==='expired',blocked=manager?.canRun(selected)===false,busy=manager?.busy||cmd.loading;
 const {kind:editKind,target:editTarget}=useCommandEditKind(text,target);
 const pendingEdit=usePendingEdit({key:'command',label:editKind==='incomplete'?'未完成的命令编辑':'上下文命令编辑',fields:[textField],include:editKind!=='read',...editTarget});
 usePendingReview(()=>{requestAnimationFrame(()=>document.getElementById('context-command')?.scrollIntoView({block:'center'}));return true;});
 const command=useDeployment(connection,target,'',text);
 let stages:unknown[]=[];
 if(kind==='change_stream'){
   try{const value=JSON.parse(pipeline);if(Array.isArray(value))stages=value;}catch{/* Validated when submitted. */}
 }
 const stream=(caps?:import('../../../shared/permissions').Capabilities)=>aggregateRule(database,collection||1,[{$changeStream:{}},...stages],caps);
 const access=usePermissions(connection,database,collection,'',relatedTargets({database,collection},stream()));
 const creation=kind==='change_stream'?access.check(stream(access.context.deployment))
   :kind==='transaction'?access.operations.transaction:access.operations.session;
 const createReason=access.loading?'正在检测访问权限，请稍候。':restriction(creation) ||
   (kind==='transaction' && !access.context.deployment?.transactions.supported?'暂时无法核对事务支持情况。':undefined);
 async function create(){
  if(!manager||busy||createReason)return;
  setInputError('');
  try{
   const stages=kind==='change_stream'?parseJson<Record<string,unknown>[]>(pipeline,'订阅管道'):undefined;
   const value=await cmd.runContext(kind==='change_stream'?'aggregate':'startSession',()=>manager.create({database,kind,collection:collection||undefined,pipeline:stages}));
   if(!value)return;
   setSelected(value.context_id||'');message.success('执行上下文已建立');
  }catch(e){setInputError(errorText(e));}
 }
 async function action(value:string){
  if(!manager||!selected||busy)return;
  try{
   const confirmation=['commit','abort','close'].includes(value)&&(current?.kind==='transaction'||!current)
     ? await ask(transactionReview(connection,selected,value),
        <Space direction="vertical"><ConnectionTarget connection={connection} resource={current?.database||target}/><Typography.Text code>{selected}</Typography.Text></Space>)
     : undefined;
   setInputError('');
   const result=await cmd.runContext(value,()=>manager.action(selected,value,confirmation),value==='next'?selected:undefined);
   if(!result)return;
   if(['close','commit','abort'].includes(value))setSelected('');
  }catch(e){
   if(errorText(e)==='已取消')return;
   setInputError(errorText(e));
  }
 }
 async function run(){
  if(blocked||busy||command.reason)return;
  setInputError('');
  try{await cmd.run(target,parseJson(text,'上下文命令'),{mode:'command',context_id:selected,...pendingEdit.commandOptions()});}
  catch(e){setInputError(errorText(e));}
 }
 return <><PageHeading title="会话、事务与订阅" extra={<Button onClick={()=>void manager?.refresh()}>核对状态</Button>}/>
 <Card title="创建上下文"><div className="control-row"><Select aria-label="上下文类型" value={kind} onChange={v=>{setInputError('');setKind(v);}} className="control-input" options={[{value:'session',label:'创建会话'},{value:'transaction',label:'启动事务'},{value:'change_stream',label:'订阅 Change Stream'}]}/><AccessButton type="primary" onClick={create} loading={busy} reason={createReason}>创建上下文</AccessButton><Typography.Text type="secondary">来源：{database}{collection?'.'+collection:''}</Typography.Text></div>
 {(createReason||creation.reason)&&<Alert showIcon type={access.loading?'info':'warning'} message={createReason||creation.reason}
   action={!access.loading?<Button onClick={()=>void access.refresh()}>重新检测</Button>:undefined}/>}
 {kind==='change_stream'&&<JsonEditor label="Change Stream 筛选管道" value={pipeline} {...(inputError.startsWith('订阅管道')?location.editor:{})} onChange={v=>{setInputError('');setPipeline(v);}} height={160}/>}</Card>
 <Card title="当前工作台的上下文" className="section-card"><Table rowKey="id" dataSource={contexts} pagination={false} scroll={{x:720}} columns={[
  {title:'上下文 ID',dataIndex:'id',render:v=><Typography.Text code copyable>{v}</Typography.Text>},
  {title:'类型',dataIndex:'kind',render:v=>contextKindLabels[v]},
  {title:'来源',render:(_,row)=>row.origin_database+(row.collection?'.'+row.collection:'')},
  {title:'状态',render:(_,row)=><Space direction="vertical" size={0}><Tag color={row.state==='active'?'green':row.state==='unknown'?'orange':'default'}>{row.state==='active'?'活动':row.state==='unknown'?'待核对':'已结束 / 过期'}</Tag>{row.state==='active'&&<small>空闲到期 {new Date(row.expires_at).toLocaleTimeString()}</small>}</Space>},
  {title:'操作',render:(_,row)=>row.state==='expired'?<Button onClick={()=>manager?.remove(row.id)}>移除记录</Button>:<Button onClick={()=>setSelected(row.id)}>选择</Button>}
 ]}/><div className="section-actions"><ContextSelector value={selected} onChange={setSelected}/></div>
 <Space wrap className="section-actions"><Button disabled={!selected||blocked||busy||current?.cursor_open===false} onClick={()=>action('next')}>读取下一批</Button><AccessButton decision={access.check({minimum:'admin',write:true})} disabled={!selected||blocked||busy||!!current&&current.kind!=='transaction'||current?.cursor_open} onClick={()=>action('commit')}>提交事务</AccessButton><Button danger disabled={!selected||blocked||busy||!!current&&current.kind!=='transaction'||current?.cursor_open} onClick={()=>action('abort')}>回滚事务</Button><Button disabled={!selected||blocked||busy||current?.cursor_open===false} onClick={()=>action('close_cursor')}>关闭当前游标</Button><Button disabled={!selected||blocked||busy} onClick={()=>action('refresh')}>刷新会话</Button><Button disabled={!selected||expired||busy} onClick={()=>action('close')}>关闭上下文</Button></Space>
 {expired&&<Alert type="warning" message="此上下文已结束或过期，请重新建立。原操作不会自动重放。"/>}
 {current?.state==='unknown'&&<Alert type="warning" message="当前上下文待核对，已暂停执行。请核对操作结果后关闭上下文。"/>}
 </Card>
 <Card id="context-command" title="在指定上下文执行命令" className="section-card"><div className="control-field"><label htmlFor="context-database">执行数据库</label><Input id="context-database" aria-label="上下文执行数据库" value={target} onChange={event=>setTarget(event.target.value)}/></div><JsonEditor label="上下文命令" value={text} {...(inputError.startsWith('上下文命令')?location.editor:{})} onChange={v=>{setInputError('');setText(v);}} height={260}/>{command.decision.reason&&<Alert showIcon type="warning" message={command.decision.reason}/>}<Space className="section-actions"><AccessHint reason={command.reason} label="执行"><RunButton onClick={run} loading={cmd.loading} disabled={!selected||blocked||busy||!target||!!command.reason}>执行</RunButton></AccessHint></Space></Card>
 {inputError&&<FailureAlert title="命令尚未执行" error={inputError} action={location.action}/>}
 <ResultView outcome={cmd.outcome} writeErrors={cmd.writeErrors} result={cmd.result} feedback={cmd.feedback} error={cmd.error} loading={busy}/></>;
}
