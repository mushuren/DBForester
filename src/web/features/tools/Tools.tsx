import { productName } from '../../../shared/brand';
import { FilePicker,FileReview,reviewFiles } from './FilePicker';
import type { ManagedFile } from '../../../shared/managed-files';
import { FilesPanel } from './FilesPanel';
import { TimeFilter,useCursorPage } from '../../shared/ui/PagedList';
import { listQuery,type Filters } from '../../shared/ui/listFilters';
import { statusPresentation } from '../../shared/ui/presentation';
import { ConnectionTarget } from '../../shared/ui/ConnectionTarget';
import { identifyConnections, connectionLabel } from '../../shared/ui/connectionLabel';
import { ReadFailure, FailureAlert } from '../../shared/ui/FailureAlert';
import { useFailure } from '../../shared/workspace/useFailure';
import { blocked, relatedTargets } from '../../../shared/permissions';
import { lockRequirements, toolRule } from '../../../shared/tool-permissions';
import { usePermissions } from '../../shared/workspace/usePermissions';
import { AccessButton } from '../../shared/ui/AccessButton';
import { jobReview, responseFor, toolReview, type Requirement } from '../../../shared/confirmation';
import { useReview } from '../../shared/ui/TargetInput';
import { usePendingEdit,usePendingReview } from '../../shared/workspace/pendingEdits';
import { useDraftState } from '../../shared/workspace/draftState';
import { useJsonDraft, usePageActive, usePageActivity, usePageLeave, useVisibleValue } from '../../shared/workspace/activity';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Card, Checkbox, Descriptions, Input, InputNumber, Select, Space, Table, Tabs, Tag, Typography, Upload } from 'antd';
import { SideDrawer, useAppConfirm } from '../../shared/ui/overlays';
import { UploadOutlined, ReloadOutlined, PlusOutlined } from '@ant-design/icons';
import { ApiError, api, connectionPath, errorText, listFrom, parseJson, post, pretty } from '../../shared/api/api';
import { JsonPreview, JsonText, JsonEditor, PageHeading, PermissionNote, ResultView } from '../../shared/ui/components';
import { StatusTag } from '../../shared/ui/StatusTag';
import ToolStatusPanel from './ToolStatusPanel';
import { exportScopeLabel, type ToolInfo } from './toolStatus';
import { useRemote } from '../../shared/workspace/useRemote';
import type { Workspace, Job, JsonObject, Connection } from '../../shared/types';
const tools=[{value:'mongodump',label:'mongodump · BSON 备份'},{value:'mongorestore',label:'mongorestore · 恢复备份'},{value:'mongoimport',label:'mongoimport · 数据导入'},{value:'mongoexport',label:'mongoexport · 数据导出'},{value:'bsondump',label:'bsondump · BSON 转 JSON'},{value:'mongostat',label:'mongostat · 状态监测'},{value:'mongotop',label:'mongotop · 读写诊断'},{value:'mongofiles',label:'mongofiles · GridFS 文件'}];
function optionDefault(kind:unknown):unknown {
 if(Array.isArray(kind))return kind[0]??'';
 if(kind==='bool')return false;
 if(['integer','workers','verbosity'].includes(String(kind)))return 1;
 if(kind==='strings')return [];
 if(kind==='object')return {};
 if(kind==='ejson')return {$oid:''};
 if(kind==='write_concern')return {w:'majority'};
 if(kind==='read_preference')return 'primary';
 return '';
}
function OptionTable({values,native=false,onAdd}:{values:Record<string,unknown>;native?:boolean;onAdd:(name:string,kind:unknown,native:boolean)=>void}){
 return <Table size="small" rowKey="name" pagination={{pageSize:8,showSizeChanger:true}} dataSource={Object.entries(values).filter(([name])=>name!=='native_options').map(([name,kind])=>({name,kind}))} columns={[{title:'参数',dataIndex:'name',render:name=><Typography.Text code>{native?'native_options.':''}{name}</Typography.Text>},{title:'类型 / 可用值',dataIndex:'kind',render:kind=><span className="tool-option-kind">{Array.isArray(kind)?kind.join(' / '):String(kind)}</span>},{title:'操作',width:80,render:(_,row)=><Button size="small" onClick={()=>onAdd(row.name,row.kind,native)}>加入</Button>}]} />;
}
interface ToolFile {id:string;name:string;size?:number;kind?:string}
function unpackJob(value:Job|{job:Job}):Job {return 'job' in value ? (value as {job:Job}).job : value as Job;}
export default function Tools({connection,database,collection,refresh}:Workspace){
 const active=usePageActive(),activity=usePageActivity();
 const ask=useReview(JSON.stringify([connection.id,connection.updated_at,connection.role,connection.read_only]));
 const [detecting,setDetecting]=useState(false);
 const [detectionError,setDetectionError,detectionFeedback]=useFailure();
 const [pollError,setPollError,pollFeedback]=useFailure();
 const [composerOpen,setComposerOpen]=useState(false),submitting=useRef(false);
 const detailsRef=useRef<HTMLElement>(null),focusDetails=useRef(false),composerErrorRef=useRef<HTMLDivElement>(null),waitingForDrawer=useRef(false);
 const verification=useRef<{destroy:()=>void}>();
 usePageLeave(()=>{verification.current?.destroy();setComposerOpen(false);setMaintenance(false);setLoading(false);});
 useEffect(()=>()=>verification.current?.destroy(),[connection.id,connection.updated_at]);

 const admin=connection.role==='admin';
 const [tab,setTab]=useState('jobs');
 const [filters,setFilters]=useState<Filters>({}),[time,setTime]=useState<Filters|null>({}),[timeKey,setTimeKey]=useState(0);
 const [applied,setApplied]=useState('');
 const remote=useCursorPage<{jobs:Job[];next_cursor?:string;first_cursor?:string}>(admin&&tab==='jobs'?connectionPath(connection.id)+'/jobs'+(applied?'?'+applied:''):null);
 const confirmDialog=useAppConfirm();
 const {message}=App.useApp();const metadata=useRemote<unknown>('/tools');const allConnections=useRemote<unknown>('/connections');const [tool,setTool]=useDraftState('tool','mongodump',{dirty:false});const [db,setDb,,,dbField]=useDraftState('database:'+tool,['mongostat','mongotop','bsondump'].includes(tool)?'':database);const [coll,setColl,,,collField]=useDraftState('collection:'+tool,['mongostat','mongotop','bsondump','mongofiles'].includes(tool)?'':collection);const [options,setOptions,,optionsField]=useJsonDraft('options:'+tool,'{}');const [input,setInput,,,inputField]=useDraftState('input:'+tool,'');const [inputName,setInputName]=useDraftState('inputName:'+tool,'',{dirty:false});const [timeout,setTimeout,,,timeoutField]=useDraftState('timeout:'+tool,3600);const [backupMode,setBackupMode,,,backupField]=useDraftState('backupMode:'+tool,'logical');const [configConnection,setConfigConnection,,,configField]=useDraftState('configConnection:'+tool,'');const [maintenance,setMaintenance]=useState(false);const [selected,setSelected]=useState<Job>();const [error,setError,feedback,reviewHint]=useFailure();const [loading,setLoading]=useState(false);
 const pendingEdit=usePendingEdit({key:'task:'+tool,label:'新建 '+tool+' 任务',fields:[dbField,collField,optionsField,inputField,timeoutField,...(tool==='mongodump'?[backupField,configField]:[])],database:db,collection:coll,locator:{tool}});
 usePendingReview(group=>{if(!group.locator.tool)return false;setTool(group.locator.tool);setComposerOpen(true);return true;});
 useEffect(()=>{if(active&&composerOpen&&error)composerErrorRef.current?.scrollIntoView({block:'nearest'});},[active,composerOpen,error]);
 const [sourceConnection,setSourceConnection]=useState('');const [sourceFile,setSourceFile]=useState('');const [copyAs,setCopyAs]=useState('input');const [copying,setCopying]=useState(false);
 const [fileRevision,setFileRevision]=useState(0);
 const refreshFiles=()=>setFileRevision(v=>v+1);
 const rows=listFrom<Job>(remote.data,'jobs');const selectedState=String(selected?.state||selected?.status||'');
 const refreshedJob=useRef('');
 useEffect(()=>{
  if(!admin||!active||!selectedState)return;
  if(['running','queued','cancelling'].includes(selectedState)){refreshedJob.current='';return;}
  const completed=selected?.id+'/'+selectedState;if(refreshedJob.current===completed)return;
  refreshedJob.current=completed;refreshFiles();remote.refreshPage();refresh();
 },[active,admin,selected?.id,selectedState,remote.refreshPage,refresh]);
 useEffect(()=>{
  if(!admin||!active||!selected)return;
  let alive=true,timer:number|undefined;
  async function read(){
   try{
    const job=unpackJob(await api<Job>(connectionPath(connection.id)+'/jobs/'+selected!.id));
    if(!alive)return;
    setPollError('');setSelected(job);
    if(['running','queued','cancelling'].includes(String(job.state||job.status)))timer=window.setTimeout(read,2000);
   }catch(e){
    if(!alive)return;
    setPollError(e);
    if(!(e instanceof ApiError&&[401,403,404].includes(e.status)))timer=window.setTimeout(read,2000);
   }
  }
  setPollError('');void read();return()=>{alive=false;window.clearTimeout(timer);};
 },[active,admin,connection.id,selected?.id,tab]);
 const shownJob=useVisibleValue(admin?selected:undefined);const shownState=String(shownJob?.state||shownJob?.status||'');const jobText=useMemo(()=>pretty(shownJob),[shownJob]);
 function focusJobDetails(){
  if(activity&&(!activity.alive||!activity.active))return;
  focusDetails.current=false;detailsRef.current?.scrollIntoView({block:'start'});detailsRef.current?.focus({preventScroll:true});
 }
 useEffect(()=>{
  if(active&&!composerOpen&&shownJob&&focusDetails.current&&!waitingForDrawer.current)focusJobDetails();
 },[active,composerOpen,shownJob]);

 const targets=identifyConnections(listFrom<Connection>(allConnections.data,'connections'));
 function confirm(rule:Requirement,recover=false,files:ManagedFile[]=[]){
   const config=targets.find(c=>c.id===(configConnection||currentOptions.config_server_connection_id));
   if(activity&&(!activity.alive||!activity.active))throw new Error('已取消');
   return ask(rule,<Space direction="vertical" style={{width:'100%'}}><ConnectionTarget connection={connection}
      resource={recover?String((selected?.spec as JsonObject)?.database||'全部数据库'):[db||'全部数据库',coll].filter(Boolean).join(' / ')}/>{recover&&<Alert type="warning" message={'恢复任务 '+selected?.id+' 留下的锁定与均衡器状态'} description="此操作按任务持久记录处理现场恢复。先核对任务详情中的恢复步骤，不会自动重放数据写入。"/>}<FileReview files={files} connection={connection}/>{!recover&&tool==='mongodump'&&backupMode==='consistent'&&<Alert type="warning" message="分片一致备份可能停止均衡器并锁定写入。须在维护窗口执行，失败后检查任务恢复状态。"/>}{!recover&&shardedRestore&&<Alert type="warning" message="将使用配套归档与清单在目标分片集群恢复数据及分片元数据。" description={'仅允许恢复至空目标或兼容的空集合；恢复期间可能暂停均衡器，失败后须先处理任务中的恢复步骤。'}/>}
      {!recover&&<Typography.Text>工具 {tool}</Typography.Text>}
      {!recover&&tool==='mongodump'&&!!(configConnection||currentOptions.config_server_connection_id)&&<Typography.Text>配置服务器 {config?connectionLabel(config):'请核对配置服务器连接'}</Typography.Text>}
      {!recover&&tool==='mongofiles'&&<Typography.Text>Bucket {String(currentOptions.prefix||'fs')} · {String(currentOptions.filename||'')} {currentOptions.id!==undefined&&pretty(currentOptions.id)}</Typography.Text>}
    </Space>);
 }
 async function start(){
  if(submitting.current||taskRestriction||!admin)return;
  const revision=activity?.revision;
  const current=()=>!activity||(activity.alive&&activity.active&&activity.revision===revision);
  const submitted=pendingEdit.capture();let sent=false;
  submitting.current=true;setError('');setLoading(true);
  try{
   if(!toolAvailable)throw new Error('所选工具不可用，请检查安装并刷新工具状态。');
   const parsed=parseJson<JsonObject>(options,'工具参数');
   if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error('工具参数必须是 JSON 对象。');
   if(tool==='mongodump'){
    parsed.backup_mode=backupMode;
    if(backupMode==='consistent'){
     if(!maintenance)throw new Error('请确认已安排一致性备份维护窗口。');
     parsed.maintenance_confirmed=true;
     if(configConnection)parsed.config_server_connection_id=configConnection;
    }
   }
   if(tool==='mongorestore'&&parsed.restore_mode==='sharded'){
    if(!input||!parsed.manifest_file_id)throw new Error('分片恢复必须选择配套的归档输入文件和备份清单。');
    if(!maintenance)throw new Error('请确认已安排分片恢复维护窗口。');
    parsed.maintenance_confirmed=true;
    if(db||coll)throw new Error('分片恢复必须使用完整归档，请清空数据库和集合字段。');
   }
   if(['mongostat','mongotop','bsondump'].includes(tool)&&(db||coll))throw new Error('此工具不接受数据库或集合参数，请清空对应字段。');
   if(backupMode==='consistent'&&tool==='mongodump'&&(db||coll))throw new Error('一致备份必须备份完整部署，请清空数据库和集合字段。');
   const spec={tool,database:db||undefined,collection:coll||undefined,options:parsed,input_file_id:input||undefined,timeout_seconds:timeout};
   const config=listFrom<Connection>(allConnections.data,'connections').find(c=>c.id===parsed.config_server_connection_id);
   if(parsed.config_server_connection_id&&!config)throw new Error('请刷新并重新选择配置服务器连接。');
   const files=await reviewFiles(connection.id,input,parsed,shardedRestore);
   if(!current()||!maySubmit.current)return;
   const confirmation=await confirm(toolReview(connection,spec,config),false,files);
   if(!current()||!maySubmit.current)return;
   sent=true;
   const job=await post<Job>(connectionPath(connection.id)+'/jobs',{...spec,confirmation});
   submitted.accept();
   remote.reload();
   if(current()){setTab('jobs');setMaintenance(false);waitingForDrawer.current=true;focusDetails.current=true;setSelected(unpackJob(job));setComposerOpen(false);message.success('任务已提交');}
  }catch(e){
    const uncertain=sent&&(!(e instanceof ApiError)||e.status>=500);
    if(uncertain){submitted.review();remote.reload();}
    if(current()&&errorText(e)!=='已取消')setError(e,uncertain?'任务可能已创建，请先核对任务列表，勿重复提交。':undefined);
  }
  finally{submitting.current=false;if(current())setLoading(false);}
 }
 async function jobAction(action:string){
  if(!selected||submitting.current)return;
  submitting.current=true;
  try{
    const body=action==='recover'?{confirmation:await confirm(jobReview(connection,selected.id),true)}:{};
    const response=await post<Job>(connectionPath(connection.id)+'/jobs/'+selected.id+'/'+action,body);
    setSelected(unpackJob(response));remote.reload();
  }catch(e){if(errorText(e)!=='已取消')setError(e);}finally{submitting.current=false;}
 }
 async function verify(){if(!selected||submitting.current)return;let result='failed',note='';verification.current=confirmDialog({title:'核对不确定的执行结果',width:600,okText:'记录核对结果',content:<Space direction="vertical" style={{width:'100%'}}><Alert type="warning" message="请先检查目标数据库的实际状态" description="这里只记录核对结果，不会重新执行任务。"/><Select defaultValue="failed" style={{width:'100%'}} onChange={value=>result=value} options={[{value:'succeeded',label:'已确认全部成功'},{value:'partial',label:'已确认部分成功'},{value:'failed',label:'已确认未成功'}]}/><Input.TextArea placeholder="填写核对依据" onChange={event=>note=event.target.value}/><ConnectionTarget connection={connection} resource={'任务 '+selected.id}/></Space>,onOk:async()=>{if(!note.trim()){message.error('请填写核对依据');throw new Error('请填写核对依据');}if(submitting.current||activity&&!activity.active)return;
    submitting.current=true;
    try{const response=await post<Job>(connectionPath(connection.id)+'/jobs/'+selected.id+'/verify',{result,note,confirmation:responseFor(jobReview(connection,selected.id,{result,note}))});setSelected(unpackJob(response));remote.reload();}
    catch(e){setError(e);remote.reload();}
    finally{submitting.current=false;}
   }});}
 async function inspect(job:Job){try{const value=unpackJob(await api<Job>(connectionPath(connection.id)+'/jobs/'+job.id));if(activity&&(!activity.alive||!activity.active))return;focusDetails.current=true;setSelected(value);}catch(e){setError(e);}}
 async function redetect(){
   setDetecting(true);
   setDetectionError('');
   try{await api('/tools?refresh=true');metadata.reload();}
   catch(e){setDetectionError(e);}
   finally{setDetecting(false);}
 }
 const checking=metadata.loading||metadata.refreshing||detecting;
 const definitions=listFrom<ToolInfo & Record<string,unknown>>(metadata.data,'tools');
 const definition=definitions.find(t=>t.name===tool);
 const definitionText=useMemo(()=>pretty(definition||{}),[definition]);
 const toolAvailable=definition?.available===true&&!metadata.loading&&!metadata.error&&!detecting;
 const publicOptions=(definition?.options||{}) as Record<string,unknown>;
 const nativeOptions=(definition?.native_options||{}) as Record<string,unknown>;
 const actions=Array.isArray(publicOptions.action)?publicOptions.action.filter((value):value is string=>typeof value==='string'):[];
 const toolChoices=definitions.length?definitions.map(d=>({value:String(d.name),label:(tools.find(t=>t.value===d.name)?.label||String(d.name))+(d.available===true?' · 可用':' · 不可用')})):tools;
 let currentOptions:JsonObject={};
 try{const parsed=parseJson<JsonObject>(options);if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))currentOptions=parsed;}catch{/* The editor keeps incomplete JSON while typing. */}
 const taskOptions={...currentOptions,...(tool==='mongodump'?{backup_mode:backupMode}:{})};
 const related=relatedTargets({database:db,collection:coll},toolRule(tool,db,coll,taskOptions));
 if(tool==='mongodump'&&backupMode==='consistent')related.push({database:'local',collection:'oplog.rs'});
 const taskAccess=usePermissions(connection,db,coll,'',related);
 const taskDecision=taskAccess.check(toolRule(tool,db,coll,taskOptions,taskAccess.context.deployment));
 const configId=tool==='mongodump'&&backupMode==='consistent'?configConnection||currentOptions.config_server_connection_id:undefined;
 const config=configId?listFrom<Connection>(allConnections.data,'connections').find(c=>c.id===configId):undefined;
 const configAccess=usePermissions(composerOpen?config:undefined,'admin');
 const configReason=configId?(config?blocked(configAccess.check({minimum:'admin',write:true,primary:true,needs:lockRequirements})):'请重新选择配置服务器连接。'):undefined;
 const taskRestriction=blocked(taskDecision)||(configReason?'配置服务器连接受限。'+configReason:undefined);
 const maySubmit=useRef(false);
 maySubmit.current=admin&&toolAvailable&&!taskRestriction;
 useEffect(()=>{setMaintenance(false);},[composerOpen,tool,db,coll,input,options,configConnection,backupMode]);
 const shardedRestore=tool==='mongorestore'&&currentOptions.restore_mode==='sharded';
 async function uploadFile(file:File,purpose:'input'|'manifest'){
  try{const body=new FormData();body.append('file',file);const uploaded=await api<ToolFile>(connectionPath(connection.id)+'/files',{method:'POST',body});if(purpose==='manifest')changeOption('manifest_file_id',uploaded.id);else{setInput(uploaded.id);setInputName(uploaded.name);}refreshFiles();message.success('文件已上传');}catch(e){setError(e);}return false;
 }
 async function copyFile(){
  if(!sourceConnection||!sourceFile)return;setCopying(true);setError('');
  try{const file=await post<ToolFile>(connectionPath(connection.id)+'/files/copy',{source_connection_id:sourceConnection,file_id:sourceFile});refreshFiles();if(copyAs==='manifest')changeOption('manifest_file_id',file.id);else{setInput(file.id);setInputName(file.name);}message.success('产物已复制到当前连接');}
  catch(e){setError(e);}finally{setCopying(false);}
 }
 function changeOption(name:string,value:unknown){try{const parsed=parseJson<JsonObject>(options,'工具参数');if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error('工具参数必须是 JSON 对象。');setOptions(pretty({...parsed,[name]:value}));}catch(e){setError(e);}}
 function addOption(name:string,kind:unknown,native:boolean){
  try{const parsed=parseJson<JsonObject>(options,'工具参数');if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error('工具参数必须是 JSON 对象。');const target=native?(parsed.native_options||{}):parsed;if(!target||typeof target!=='object'||Array.isArray(target))throw new Error('native_options 必须是 JSON 对象。');const values=target as JsonObject;
   if(name in values){message.info('参数已在编辑器中，保留当前值。');return;}
   const changed={...values,[name]:optionDefault(kind)};setOptions(pretty(native?{...parsed,native_options:changed}:changed));
  }catch(e){setError(e);}
 }

 return <><PageHeading refreshing={remote.busy||metadata.refreshing} title="官方工具与任务" extra={<><AccessButton decision={taskAccess.operations.tasks} type="primary" icon={<PlusOutlined/>} disabled={!admin} onClick={()=>{setError('');setComposerOpen(true);}}>新建任务</AccessButton><Button icon={<ReloadOutlined/>} loading={checking} onClick={redetect}>刷新工具状态</Button><AccessButton decision={taskAccess.operations.tasks} icon={<ReloadOutlined/>} disabled={!admin} onClick={()=>{setTab('jobs');remote.reload();}}>刷新任务</AccessButton></>}/><PermissionNote connection={connection} admin/>
 <ToolStatusPanel tools={definitions} checking={checking} error={detectionError||metadata.error}
   feedback={detectionError?detectionFeedback:metadata.feedback} refresh={<Button size="small" onClick={redetect}>重新检测</Button>}/>
 <Card className="section-card">{!admin?<Alert type="info" showIcon message={`查看和管理任务需要 ${productName} 连接管理员权限。`}/>:<>
   <Tabs activeKey={tab} onChange={setTab} items={[{key:'jobs',label:'任务列表'},{key:'files',label:'文件管理'}]}/>
   {tab==='files'?<FilesPanel connection={connection} connections={targets} openJob={id=>{setTab('jobs');void inspect({id,tool:'',status:''});}}/>:<>
    <form style={{marginBottom:12}} onSubmit={e=>{e.preventDefault();if(time){setApplied(listQuery({...filters,...time}));remote.reload();}}}>
      <Space wrap>
        <TimeFilter key={timeKey} onChange={setTime}/>
        <Select aria-label="任务工具" style={{width:185}} placeholder="全部工具" allowClear options={tools} value={filters.tool} onChange={tool=>setFilters({...filters,tool})}/>
        <Select aria-label="任务状态" style={{width:142}} placeholder="全部状态" allowClear value={filters.state} onChange={state=>setFilters({...filters,state})}
          options={['queued','running','cancelling','cancelled','succeeded','timed_out','partial','failed','needs_recovery','unknown','needs_verification','verified'].map(value=>({value,label:statusPresentation(value).label}))}/>
        <Input aria-label="任务编号" placeholder="任务编号" value={filters.job_id||''} allowClear style={{width:184}} onChange={e=>setFilters({...filters,job_id:e.target.value})}/>
        <Button onClick={()=>{setFilters({});setTime({});setTimeKey(n=>n+1);setApplied('');remote.reload();}}>重置</Button>
        <Button htmlType="submit" type="primary" disabled={!time}>查询</Button>
      </Space>
    </form>
    <ReadFailure query={remote} title="任务列表加载失败"/>
    <Table<Job> rowKey="id" size="small" scroll={{x:780}} dataSource={rows} loading={remote.busy} pagination={false} columns={[
      {title:'任务 ID',width:304,render:(_,j)=><Button type="link" style={{paddingInline:0}} onClick={()=>inspect(j)}>{j.id}</Button>},
      {title:'工具',render:(_,j)=>j.tool||String((j.spec as JsonObject)?.tool||'')},
      {title:'目标',render:(_,j)=>[j.database_name,j.collection_name].filter(Boolean).join('.')||'—'},
      {title:'状态',render:(_,j)=><StatusTag state={j.id===shownJob?.id?shownState:j.state||j.status}/>},
      {title:'创建时间',render:(_,j)=>j.created_at?new Date(typeof j.created_at==='number'?j.created_at*1000:j.created_at).toLocaleString('zh-CN'):'—'}
    ]}/>{remote.controls}
   </>}
 </>}</Card>
<SideDrawer title="新建任务" placement="right" width="min(960px, 100vw)" open={active&&composerOpen} onClose={()=>{if(!loading)setComposerOpen(false);}} closable={!loading} maskClosable={!loading} keyboard={!loading} rootClassName="tool-task-drawer" afterOpenChange={open=>{if(!open){waitingForDrawer.current=false;if(focusDetails.current)requestAnimationFrame(focusJobDetails);}}} footer={<div className="tool-task-footer"><Button disabled={loading} onClick={()=>setComposerOpen(false)}>关闭</Button><AccessButton reason={taskRestriction} type="primary" disabled={!admin||!toolAvailable} loading={loading} onClick={start}>{toolReview(connection,{tool,options:currentOptions}).level==='direct'?'开始任务':'预览并运行'}</AccessButton></div>}>
<div ref={composerErrorRef}>{error&&<FailureAlert title={reviewHint?'任务提交结果待核对':'任务操作未完成'} reviewHint={reviewHint} error={error} feedback={feedback}/>}</div>
 {(taskRestriction||taskDecision.reason)&&<Alert type="warning" showIcon message={taskRestriction||taskDecision.reason} className="section-actions"/>}
 {!metadata.loading&&!toolAvailable&&<Alert type="warning" showIcon message={String(definition?.unavailable_reason||'尚未取得所选工具的可用状态，请刷新检查。')} description="当前工具的新任务暂不可用。已有任务、文件下载和现场恢复仍可操作。" style={{marginTop:16,marginBottom:16}}/>}
 <div className="tool-task-form"><div className="field-stack"><label htmlFor="task-tool">工具</label><Select id="task-tool" aria-label="工具" value={tool} onChange={v=>{setTool(v);setMaintenance(false);setCopyAs('input');}} options={toolChoices} style={{width:'100%'}}/><div className="field-pair"><Input addonBefore="数据库" value={db} onChange={e=>setDb(e.target.value)} placeholder="留空为全部"/><Input addonBefore="集合" value={coll} onChange={e=>setColl(e.target.value)} placeholder="可选"/></div>{tool==='mongodump'&&<><Select value={backupMode} onChange={v=>{setMaintenance(false);setBackupMode(v);if(v==='consistent'){setDb('');setColl('');}}} style={{width:'100%'}} options={[{value:'logical',label:'普通逻辑导出'},{value:'consistent',label:'按拓扑执行一致备份流程'}]}/>{backupMode==='consistent'&&<><Select allowClear value={configConnection||undefined} onChange={v=>{setMaintenance(false);setConfigConnection(v||'');}} style={{width:'100%'}} placeholder="分片部署：选择配置服务器连接" options={targets.filter(c=>c.role==='admin').map(c=>({value:c.id,label:connectionLabel(c)}))}/><Checkbox checked={maintenance} onChange={e=>setMaintenance(e.target.checked)}>已安排维护窗口，并确认允许执行所需锁定操作</Checkbox></>}</>}
 {tool==='mongorestore'&&<><Select value={String(currentOptions.restore_mode||'standard')} onChange={value=>{setMaintenance(false);changeOption('restore_mode',value);if(value==='sharded'){setDb('');setColl('');}}} style={{width:'100%'}} options={[{value:'standard',label:'标准恢复'},{value:'sharded',label:'分片集群恢复 · 归档与备份清单'}]}/>{shardedRestore&&<><Alert type="warning" showIcon message="需要一致备份产生的配套归档与 sharded-manifest.json" description="两份文件必须已上传或复制到当前目标连接。服务端会校验归档摘要，目标相关集合须不存在或为空且兼容。此流程自动排除 config.*，禁止 drop、oplogReplay、命名空间映射或筛选。"/><FilePicker cid={connection.id} value={typeof currentOptions.manifest_file_id==='string'?currentOptions.manifest_file_id:undefined} onChange={file=>changeOption('manifest_file_id',file?.id||'')} placeholder="选择当前连接的分片备份清单" revision={fileRevision}/><Space wrap><Upload showUploadList={false} beforeUpload={file=>uploadFile(file,'manifest')}><Button icon={<UploadOutlined/>} disabled={!admin}>上传备份清单</Button></Upload><Button onClick={refreshFiles} icon={<ReloadOutlined/>}>刷新文件</Button></Space><Checkbox checked={maintenance} onChange={event=>setMaintenance(event.target.checked)}>已确认目标与维护窗口，允许执行恢复所需的均衡器维护操作</Checkbox></>}</>}
 {actions.length>0&&<Select value={typeof currentOptions.action==='string'?currentOptions.action:undefined} onChange={value=>changeOption('action',value)} placeholder="选择官方工具动作" style={{width:'100%'}} options={actions.map(value=>({value,label:value}))}/>}
 <JsonEditor label="工具参数（JSON；原生命令行选项放在 native_options 对象中）" value={options} onChange={setOptions} height={260}/>
 {tool==='mongofiles'&&<Typography.Paragraph type="secondary">动作列表来自后端公开能力。按 ID 操作使用 id 字段填写 Extended JSON，例如 <Typography.Text code><JsonText value={'{"id":{"$oid":"…"}}'}/></Typography.Text>；其他参数可从参数参考中加入。</Typography.Paragraph>}
 <FilePicker cid={connection.id} value={input} onChange={file=>{setInput(file?.id||'');setInputName(file?.name||'');}} revision={fileRevision} placeholder="选择当前连接已有的输入文件 / 备份归档"/><Space wrap><Upload showUploadList={false} beforeUpload={file=>uploadFile(file,'input')}><Button icon={<UploadOutlined/>} disabled={!admin}>上传输入文件</Button></Upload>{inputName&&<Tag closable onClose={()=>{setInput('');setInputName('');}}>{inputName}</Tag>}</Space><Input value={input} onChange={e=>{setInput(e.target.value);setInputName("");}} placeholder="输入文件 ID（用于恢复、导入、BSON 转换）"/><div className="control-group"><Typography.Text>超时秒数</Typography.Text><InputNumber min={10} max={86400} value={timeout} onChange={v=>setTimeout(v||3600)}/></div>
 </div></div><details className="parameter-details tool-reference"><summary>参数参考</summary><Card extra={typeof definition?.documentation==='string'&&<a href={definition.documentation} target="_blank" rel="noreferrer">官方文档</a>}>{metadata.error?<Alert type="warning" message={metadata.error}/>:<><Tabs items={[
 {key:'structured',label:'结构化选项',children:<OptionTable values={publicOptions} onAdd={addOption}/>},
 {key:'native',label:'原生参数',children:<><Alert type="info" showIcon message="这些参数放在 native_options 中，保留 MongoDB 官方参数名称。" style={{marginBottom:12}}/><OptionTable values={nativeOptions} native onAdd={addOption}/></>},
 {key:'limits',label:'托管与限制',children:<><Typography.Title level={5}>页面与执行器管理的参数</Typography.Title><Space wrap>{Array.isArray(definition?.managed_options)&&definition.managed_options.map(value=><Tag key={String(value)}>{String(value)}</Tag>)}</Space><Typography.Title level={5}>当前不直接开放的参数</Typography.Title><Table size="small" rowKey="name" pagination={false} dataSource={(Array.isArray(definition?.unsupported_options)?definition.unsupported_options:[]) as JsonObject[]} columns={[{title:'参数',dataIndex:'name',render:value=><code>{String(value)}</code>},{title:'原因',dataIndex:'reason',render:value=>String(value)}]}/>{definition?.action_notes&&<details className="parameter-details"><summary>动作说明</summary><JsonPreview label="动作说明" value={pretty(definition.action_notes)}/></details>}</>},
 {key:'metadata',label:'完整说明',children:<JsonEditor label="工具说明" readOnly value={definitionText} height={360}/>}
 ]}/></>}<Typography.Paragraph type="secondary">连接认证与文件路径由页面和执行器管理，其他公开参数均可在 JSON 编辑器中配置。</Typography.Paragraph></Card></details>
 <details className="parameter-details tool-file-copy"><summary>从其他连接复制备份产物</summary><Card><Typography.Paragraph type="secondary">在当前管理服务内复制已有产物，不会执行数据库恢复。两端都需要连接管理员权限；分片恢复须分别复制归档与清单。</Typography.Paragraph><div className="control-row"><Select allowClear showSearch optionFilterProp="label" value={sourceConnection||undefined} onChange={value=>{setSourceConnection(value||'');setSourceFile('');}} placeholder="源连接" className="control-input" options={targets.filter(item=>item.role==='admin'&&item.id!==connection.id).map(item=>({value:item.id,label:connectionLabel(item)}))}/><FilePicker key={sourceConnection} cid={sourceConnection} value={sourceFile} onChange={file=>setSourceFile(file?.id||'')} revision={fileRevision} className="control-input" placeholder="源连接的文件 / 任务产物"/><Select value={copyAs} onChange={setCopyAs} className="control-input" options={[{value:'input',label:'用作输入文件 / 归档'},{value:'manifest',label:'用作分片备份清单',disabled:tool!=='mongorestore'}]}/><Button disabled={!sourceConnection} icon={<ReloadOutlined/>} onClick={refreshFiles}>刷新源文件</Button><Button type="primary" disabled={!admin||!sourceConnection||!sourceFile} loading={copying} onClick={copyFile}>复制到当前连接</Button></div></Card></details>
</SideDrawer>
 {tab==='jobs'&&shownJob&&<section ref={detailsRef} tabIndex={-1} aria-label="任务详情"><Card title={'任务详情 · '+shownJob.id} className="section-card" extra={<Space><Button onClick={()=>inspect(shownJob)}>刷新</Button><Button disabled={!['queued','running'].includes(shownState)} onClick={()=>jobAction('cancel')}>取消任务</Button>{shownState==='unknown'&&<Button onClick={()=>void verify()}>记录核对结果</Button>}{shownState==='needs_recovery'&&<Button danger onClick={()=>jobAction('recover')}>恢复锁与均衡器状态</Button>}</Space>}>
   {pollError&&<FailureAlert title="任务状态刷新失败" error={pollError} feedback={pollFeedback}>当前显示上次获取的任务状态。</FailureAlert>}
   {shownState==='unknown'&&<Alert type="warning" showIcon message="任务结果待核对" description="请核对实际数据及任务产物，确认结果前勿重复执行。"/>}
   <Descriptions items={[
     {key:'state',label:'状态',children:<StatusTag state={shownState}/>},
     ...shownJob.export_scope ? [{key:'scope',label:'导出范围',span:3,children:exportScopeLabel(shownJob.export_scope)}] : [],
   ]}/><JsonEditor label="任务详情" readOnly value={jobText} height={400}/>{Array.isArray(shownJob.artifacts)&&<Space wrap className="section-actions">{shownJob.artifacts.map((artifact,index)=>{const a=(typeof artifact==='string'?{id:artifact,name:artifact}:artifact) as JsonObject;if(a.removal_status)return <Tag key={index}>{String(a.name||a.id)} · {a.removal_status==='deleted'?'文件已删除':a.removal_status==='missing'?'文件已缺失':'清理结果待核对'}</Tag>;return <a key={index} href={'/api'+connectionPath(connection.id)+'/files/'+encodeURIComponent(String(a.id||a.file_id||''))} download>{String(a.name||a.filename||'下载产物 '+(index+1))}</a>;})}</Space>}</Card></section>}
 {!composerOpen&&tab==='jobs'&&(shownJob||error)&&(reviewHint?<FailureAlert title="任务提交结果待核对" error={error} feedback={feedback} reviewHint={reviewHint}/>:<ResultView result={shownJob} error={error} feedback={feedback}/>)}</>;
}
