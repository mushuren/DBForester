import { metadataScope, type CollectionListing } from '../../shared/api/resourceMetadata';
import { ReadFailure, useErrorLocation } from '../../shared/ui/FailureAlert';
import { usePendingEdit,usePendingReview } from '../../shared/workspace/pendingEdits';
import { AccessButton } from '../../shared/ui/AccessButton';
import { usePermissions } from '../../shared/workspace/usePermissions';
import { routerRequired } from '../../../shared/deployment';
import { createRule } from '../../../shared/command-permissions';
import { blocked, collection, database as dbAction, relatedTargets, type Rule } from '../../../shared/permissions';
import { PlusOutlined,ReloadOutlined } from '@ant-design/icons';
import { Alert,App,Button,Card,Form,Input,Select,Space,Table,Tabs } from 'antd';
import { AppModal } from '../../shared/ui/overlays';
import { useEffect,useState } from 'react';
import { connectionPath,listFrom,parseJson,pathPart,pretty } from '../../shared/api/api';
import type { Collection,Database,JsonObject,Workspace } from '../../shared/types';
import { JsonEditor,JsonPreview,JsonSnippet,PageHeading,PermissionNote,ResultView,WriteNotice } from '../../shared/ui/components';
import { usePageActive,usePageLeave,useVisibleValue } from '../../shared/workspace/activity';
import { useDraftState } from '../../shared/workspace/draftState';
import { useCommand } from '../../shared/workspace/useCommand';
import { useRemote } from '../../shared/workspace/useRemote';
import { collectionConfiguration, collectionChanges } from './collectionConfiguration';
import DatabaseList from './DatabaseList';
import { useDatabaseView } from './DatabaseView';
const emptyDatabases: Database[] = [];
export default function Databases(workspace:Workspace) {
 const {message}=App.useApp();
 const {connection,database,selectDatabase,selectCollection,refresh}=workspace;
 const {view,update}=useDatabaseView();
 const active=usePageActive(), list=view.tab==='list';
 useEffect(()=>{if(active&&workspace.intent?.page==='databases')update({tab:'collections'});},[workspace.intent]);
 const base=connectionPath(connection.id)+'/databases';
 const scope=metadataScope(connection);
 const names=useRemote<{databases:Database[]}>(base,0,{scope,active:list,refreshOnInvalidate:true});
 const databases=names.data?.databases??emptyDatabases;
 const listing=usePermissions(connection,database,workspace.collection);
 const direct=listing.context.deployment?.directShardRestricted;
 const restricted=direct||listing.report?.checks[0]?.has_database_grant===false;
 const query=useRemote<CollectionListing>(restricted||listing.loading?null:base+'/'+pathPart(database)+'/collections',0,{scope,active:!list,refreshOnInvalidate:true});
 const command=useCommand(connection);const [dialog,setDialog]=useState<'create'|'modify'|'rename'|null>(null);const [form]=Form.useForm();const [target,setTarget]=useState('');
 const location=useErrorLocation(dialog&&dialog!=='rename'&&!command.feedback&&command.error.startsWith('集合参数')?command.error:undefined);
 const rows=listFrom<Collection>(useVisibleValue(query.data),'collections');
 const [page,setPage]=useState(1),[size,setSize]=useState(15);
 const current=Math.min(page,Math.max(1,Math.ceil(rows.length/size)));
 const visible=rows.slice((current-1)*size,current*size);
 const access=usePermissions(connection,database,workspace.collection,'',visible.map(row=>({database,collection:row.name})));
 const manage=access.check({minimum:'admin',write:true,primary:true,unsupported:direct?routerRequired:undefined});
 const [draft,setDraft,resetDraft,clearPrivate,draftField]=useDraftState('form:'+dialog+':'+target,()=>{
  const baseline=dialog==='modify'?collectionConfiguration(rows.find(row=>row.name===target)?.options):{};
  return {baseline,options:pretty(baseline),kind:'collection',values:{database,name:target} as Record<string,string>};
 },{jsonPaths:['options','values.pipeline']});
 const pending=usePendingEdit({key:'form:'+dialog+':'+target,label:dialog==='create'?'创建集合':dialog==='rename'?'重命名集合':'修改集合配置',fields:[draftField],include:!!dialog,locator:{dialog:dialog??'',target},database:draft.values.database,collection:draft.values.name});
 usePendingReview(group=>{
   const type=group.locator.dialog;
   if(!['create','modify','rename'].includes(type))return false;
   if(type!=='create')update({tab:'collections'});
   open(type as 'create'|'modify'|'rename',group.locator.target);
   return true;
 });
 const {baseline,options,kind}=draft;
 const formDb=draft.values.database||database, formName=draft.values.name||target;
 function formRule(canReadView?:boolean):Rule {
  const rule:Rule={write:true,primary:true,minimum:'admin'};
  if(dialog==='modify')return {...rule,needs:[collection('collMod')]};
  if(dialog==='rename')return {...rule,needs:[dbAction('renameCollectionSameDB')]};
  let extras:JsonObject={};
  try{
    extras=parseJson<JsonObject>(options);
    if(kind==='view')extras={...extras,viewOn:draft.values.viewOn,pipeline:parseJson(draft.values.pipeline||'[]')};
  }catch{/* The editor reports incomplete input on submit. */}
  return {...rule,...createRule(formDb,{...extras,create:formName},canReadView)};
 }
 const formAccess=usePermissions(dialog?connection:undefined,formDb,formName,'',
   relatedTargets({database:formDb,collection:formName},formRule()));
 const submitDecision=formAccess.check(formRule(formAccess.operations.find.state==='available'));
 const restriction=blocked(submitDecision);
 const setOptions=(options:string)=>setDraft(previous=>({...previous,options}));
 const setKind=(kind:string)=>setDraft(previous=>({...previous,kind}));
 usePageLeave(()=>{setDialog(null);clearPrivate();form.resetFields();});
 useEffect(()=>{if(dialog){form.resetFields();form.setFieldsValue(draft.values);}},[dialog,target]);
 function open(type:'create'|'modify'|'rename',name='') {setTarget(name);setDialog(type);command.clearFeedback();}
 async function submit(){if(restriction)return;try{const values=await form.validateFields();const extras=parseJson<JsonObject>(options,'集合参数');let body:JsonObject;
 if(dialog==='create'){body={create:values.name,...extras};body.create=values.name;if(kind==='view'){body.viewOn=values.viewOn;body.pipeline=parseJson(values.pipeline||'[]','视图管道');}if(kind==='timeseries'){body.timeseries={timeField:values.timeField,...(values.metaField?{metaField:values.metaField}:{})};}}
 else if(dialog==='rename') body={renameCollection:database+'.'+values.name,to:database+'.'+values.newName,dropTarget:false};
 else {const changes=collectionChanges(baseline,extras);if(!changes.rows.length){message.info('没有需要提交的配置变更');return;}body={collMod:values.name,...changes.options};body.collMod=values.name;}
 const result=await command.run(dialog==='rename'?'admin':values.database,body,{...pending.commandOptions()});
 if(result){resetDraft();setDialog(null);refresh();if(list)message.success('创建成功');}
 }catch(e){command.setError(e);}}
 async function dropDatabase(){
   if(!await command.run(database,{dropDatabase:1}))return;
   const remaining=databases.filter(row=>row.name!==database);
   update({tab:'list'});
   selectDatabase(remaining.find(row=>row.name==='admin')?.name??remaining[0]?.name??'admin');
   refresh();
   message.success('已删除数据库 '+database);
 }
 return <><PageHeading refreshing={list?names.refreshing:query.refreshing} title="数据库与集合" extra={<><Button icon={<ReloadOutlined/>} onClick={refresh}>刷新</Button><AccessButton type="primary" icon={<PlusOutlined/>} decision={manage} onClick={()=>open('create')}>创建数据库 / 集合</AccessButton></>}/>
 <Tabs activeKey={view.tab} onChange={key=>update({tab:key==='list'?'list':'collections'})}
   items={[{key:'list',label:'数据库列表'},{key:'collections',label:'集合管理'}]}/>
 <PermissionNote connection={connection} admin/>
 {list ? active && (names.error ? <ReadFailure query={names} title="数据库列表加载失败" retry={refresh}/> :
   <DatabaseList database={database} connectionId={connection.id} databases={databases}
     statsRestriction={direct?routerRequired:undefined} loading={names.loading} refreshing={names.refreshing||listing.loading} onOpen={name=>{update({tab:'collections'});selectDatabase(name);}}/>
 ) : <>
 <ReadFailure query={query} title="集合列表加载失败"/>
 {query.data?.has_more&&<Alert type="warning" message="已达到 10,000 项显示上限，可在资源中按库查找。"/>}
 {(restricted||query.data?.restricted)?<Alert type="info" showIcon message={direct?routerRequired:"当前账号在此数据库中没有可列出的授权资源。"}/>:query.data?.names_only&&<Alert type="info" showIcon message="仅列出已授权的集合。查看完整列表和配置需要此库的 listCollections 权限。"/>}
 <Card title={database}><Table rowKey="name" loading={query.loading} dataSource={rows} columns={[
   {title:'集合',dataIndex:'name',render:(name:string)=><Button type="link" onClick={()=>selectCollection(name)}>{name}</Button>},
   {title:'类型',dataIndex:'type'},
   {title:'选项',dataIndex:'options',render:value=>query.data?.names_only?'—':<JsonSnippet label="集合选项" className="inline-json" value={JSON.stringify(value||{})}/>},
   {title:'操作',render:(_,row)=><Space wrap>
     <AccessButton decision={access.check({needs:[collection('collStats',database,row.name)]})} onClick={()=>command.run(database,{aggregate:row.name,pipeline:[{$collStats:{storageStats:{}}}],cursor:{}})}>统计</AccessButton>
     <AccessButton decision={access.check({minimum:'admin',write:true,primary:true,needs:[collection('collMod',database,row.name)]})} onClick={()=>open('modify',row.name)}>验证 / 配置</AccessButton>
     <AccessButton decision={access.operations.rename} onClick={()=>open('rename',row.name)}>重命名</AccessButton>
     <AccessButton danger decision={access.check({minimum:'admin',write:true,primary:true,needs:[collection('dropCollection',database,row.name)]})} onClick={async()=>{if(await command.run(database,{drop:row.name})){refresh();}}}>删除</AccessButton>
   </Space>},
 ]} pagination={{current,onChange:(p,s)=>{setPage(p);setSize(s);},pageSize:size,showSizeChanger:true,pageSizeOptions:[10,15,20,50]}}/></Card>
 <Space className="section-actions"><AccessButton decision={access.operations.dbStats} onClick={()=>command.run(database,{dbStats:1})}>数据库统计</AccessButton><AccessButton danger decision={access.operations.dropDatabase} onClick={dropDatabase}>删除数据库</AccessButton></Space>
 <ResultView outcome={command.outcome} writeErrors={command.writeErrors} contextId={command.contextId} onNext={command.next} onClose={command.closeCursor} result={command.result} feedback={command.feedback} error={command.error} loading={command.loading}/>
 </>}
 <AppModal destroyOnClose open={!!dialog} title={dialog==='create'?'创建数据库 / 集合':dialog==='rename'?'重命名集合':'修改集合配置'} onCancel={()=>{if(!command.loading){resetDraft();pending.clear();setDialog(null);}}} onOk={submit} okButtonProps={{disabled:!!restriction}} confirmLoading={command.loading} width={760} okText="执行">
 {submitDecision.reason&&<Alert type="warning" showIcon message={submitDecision.reason}/>}
 {dialog==='modify'&&query.data?.names_only&&<Alert type="info" message="未取得原配置，请只填写需要修改的选项。"/>}
 <WriteNotice action={location.action} feedback={command.feedback} error={command.error} outcome={command.outcome} result={command.result}/>
 <Form disabled={command.loading} form={form} layout="vertical" onValuesChange={changed=>setDraft(previous=>({...previous,values:{...previous.values,...changed}}))}><Form.Item name="database" label="数据库名称" rules={[{required:true}]}><Input disabled={dialog!=='create'}/></Form.Item><Form.Item name="name" label="集合名称" rules={[{required:true}]}><Input disabled={dialog!=='create'}/></Form.Item>
 {dialog==='create'&&<><Form.Item label="集合类型"><Select value={kind} onChange={setKind} options={[{value:'collection',label:'普通集合'},{value:'view',label:'视图'},{value:'timeseries',label:'时序集合'}]}/></Form.Item>{kind==='view'&&<><Form.Item name="viewOn" label="源集合" rules={[{required:true}]}><Input/></Form.Item><Form.Item name="pipeline" label="聚合管道" initialValue="[]"><Input.TextArea rows={4}/></Form.Item></>}{kind==='timeseries'&&<><Form.Item name="timeField" label="时间字段" rules={[{required:true}]}><Input/></Form.Item><Form.Item name="metaField" label="元数据字段"><Input/></Form.Item></>}</>}
 {dialog==='rename'&&<Form.Item name="newName" label="新集合名称" rules={[{required:true}]}><Input/></Form.Item>}</Form>
 {dialog!=='rename'&&<JsonEditor readOnly={command.loading} label={dialog==='modify'?'collMod 配置（保留未提供的现有选项）':'其他原生集合选项，例如 validator、capped、size'} value={options} {...location.editor} onChange={v=>{if(location.action)command.setError('');setOptions(v);}} height={220}/>}
 {dialog==='modify'&&<div className="section-actions"><details><summary>打开时的集合配置</summary><JsonPreview label="打开时的集合配置" value={pretty(baseline)}/></details><CollectionDiff before={baseline} value={options}/></div>}
 </AppModal></>;
}

function CollectionDiff({before,value}:{before:JsonObject;value:string}) {
 try {const changes=collectionChanges(before,parseJson(value));return changes.rows.length?<JsonPreview label="将提交的配置变更" value={pretty(changes.rows)}/>:<Alert type="info" message="尚无配置变更；未提供的选项保持不变。"/>;}catch{return null;}
}
