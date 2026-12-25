import ResourceTree,{ type ResourceSession } from '../features/resources/ResourceTree';
import type { ResourceIntent } from '../features/resources/treeModel';
import { collectionPath, metadataScope, type CollectionListing } from '../shared/api/resourceMetadata';
import { invalidateIndexes } from '../shared/api/indexListings';
import { ConnectionPicker, ConnectionTarget } from '../shared/ui/ConnectionTarget';
import { identifyConnections } from '../shared/ui/connectionLabel';
import { overview, sections, systemItems, type MainPage } from './navigation';
import { LockOutlined, SettingOutlined } from '@ant-design/icons';
import { usePermissions } from '../shared/workspace/usePermissions';
import { navigationRestriction } from '../shared/workspace/navigationPermissions';
import { AccessHint } from '../shared/ui/AccessButton';
import { transactionReview, responseFor } from '../../shared/confirmation';
import { ApiOutlined,AuditOutlined,ClusterOutlined,CodeOutlined,DatabaseOutlined,FileTextOutlined,FolderOpenOutlined,FundOutlined,LogoutOutlined,MenuFoldOutlined,MenuUnfoldOutlined,PartitionOutlined,SafetyCertificateOutlined,TeamOutlined,ToolOutlined } from '@ant-design/icons';
import { Alert,App,Avatar,Button,Drawer,Dropdown,Layout,Menu,Space,Spin,Tag,Typography } from 'antd';
import { SideDrawer, useAppConfirm } from '../shared/ui/overlays';
import { useCallback,useEffect,useLayoutEffect,useMemo,useReducer,useRef,useState,useSyncExternalStore,type ReactNode } from 'react';
import Audit from '../features/audit/Audit';
import Authentication from '../features/auth/Authentication';
import {checkSetup,type SetupRequest,type SetupResult} from '../features/auth/setupFlow';
import { acceptResetResult,clearSetupToken,consumeSetupLink } from '../features/auth/setupLink';
import Connections from '../features/connections/Connections';
import Team from '../features/team/Team';
import { api,clearReadSession,connectionPath,errorText,listFrom,pathPart,post,postOperation,setCsrf } from '../shared/api/api';
import { reads } from '../shared/api/queries';
import { isMetadataPath } from '../shared/api/readCache';
import { DatabaseViewProvider } from '../features/databases/DatabaseView';
import type { Collection,Connection,ConnectionList,Database,User,Workspace } from '../shared/types';
import Brand from '../shared/ui/Brand';
import AboutDialog from '../shared/ui/AboutDialog';
import { desktop } from '../desktop/bridge';
import { protectWorkspace } from '../desktop/workspaceUnload';
import { editIdentity, workspaceIdentity } from '../shared/workspace/pageActivity';
import { useRemote } from '../shared/workspace/useRemote';
import ResourceToolbar from './ResourceToolbar';
import { initialResourceSelection, resourceSelection } from './resourceSelection';
import { ConnectionContexts } from '../shared/workspace/connectionContexts';
import { ConnectionContextsContext, ContextNotice } from '../shared/workspace/contexts';
import { DraftStore } from '../shared/workspace/drafts';
import { PendingOwnerContext, bindPendingReview, reviewPendingEdit } from '../shared/workspace/pendingEdits';
import OperationRecords from "../shared/ui/OperationRecords";
import PendingEditsList from '../shared/ui/PendingEditsList';
import type { PendingEditSummary } from '../../shared/pending-edits';
import { DraftScopeContext, DraftStoreContext } from '../shared/workspace/draftState';
import WorkspacePages,{ type WorkspaceHandle } from './WorkspacePages';
const setupStorage = {
 getItem: (key:string) => window.sessionStorage.getItem(key),
 setItem: (key:string,value:string) => window.sessionStorage.setItem(key,value),
 removeItem: (key:string) => window.sessionStorage.removeItem(key),
};

const icons = {
 overview:<FundOutlined/>, databases:<DatabaseOutlined/>, documents:<FileTextOutlined/>, indexes:<PartitionOutlined/>,
 principals:<SafetyCertificateOutlined/>, cluster:<ClusterOutlined/>, catalog:<CodeOutlined/>, sessions:<ApiOutlined/>,
 gridfs:<FolderOpenOutlined/>, tools:<ToolOutlined/>,
};
const systemIcons = {connections:<ApiOutlined/>,team:<TeamOutlined/>,audit:<AuditOutlined/>,settings:<SettingOutlined/>};
export default function Application(){
 const confirmDialog=useAppConfirm();
 const {message}=App.useApp();const drafts=useRef(new DraftStore()).current;const switching=useRef(false);const [user,setUser]=useState<User|null>(null);const [initialized,setInitialized]=useState(true);const [setupToken,setSetupToken]=useState<string|null>(null);const [booting,setBooting]=useState(true);const [bootError,setBootError]=useState('');const [revision,setRevision]=useState(0);const [active,setActive]=useState('');const [resource,dispatchResource]=useReducer(resourceSelection,initialResourceSelection);const {database,collection}=resource;const [page,setPage]=useState('overview');const [collapsed,setCollapsed]=useState(()=>window.matchMedia('(max-width: 991px)').matches);const [narrow,setNarrow]=useState(()=>window.matchMedia('(max-width: 991px)').matches);
 useEffect(()=>{const query=window.matchMedia('(max-width: 991px)');const change=()=>{setNarrow(query.matches);setCollapsed(query.matches);};query.addEventListener('change',change);return()=>query.removeEventListener('change',change);},[]);
 const pendingSnapshot=useSyncExternalStore(drafts.subscribe,drafts.pendingSnapshot);
 const pending=useMemo(()=>JSON.parse(pendingSnapshot) as PendingEditSummary[],[pendingSnapshot]);
 const [pendingOpen,setPendingOpen]=useState(false);
 const [aboutOpen,setAboutOpen]=useState(false);
 const settingsAfterDrawer=useRef(false);
 const globalScope=user?workspaceIdentity(user,{id:'',role:'',read_only:false},'',''):'empty';
 const authGeneration=useRef(0);const knownInitialized=useRef<boolean|null>(null);
 const workspaceRef=useRef<WorkspaceHandle>(null);
 const treeSessions=useRef(new Map<string,ResourceSession>());
 const [resources,showResources]=useState(false);
 const [intent,setIntent]=useState<ResourceIntent>();
 function clearIdentity(){setAboutOpen(false);settingsAfterDrawer.current=false;treeSessions.current.clear();showResources(false);setIntent(undefined);drafts.clear();clearReadSession();setUser(null);setCsrf('');setActive('');dispatchResource({type:'reset'});setPage('overview');}
 const setupInProgress=useRef(false);
 const [loginNotice,setLoginNotice]=useState('');
 async function setup(values?:SetupRequest):Promise<SetupResult['state']>{
  const generation=++authGeneration.current;
  setupInProgress.current=true;
  let verifying=false;
  try{
   const result=await checkSetup({
    create:payload=>post('/auth/setup',payload),
    status:()=>api('/auth/status'),
    me:()=>api('/auth/me'),
   },values);
   if(authGeneration.current!==generation)return 'unknown';
   verifying=result.state==='unknown'||result.state==='session-unknown';
   if(result.state==='unknown'||result.state==='not-created')return result.state;
   knownInitialized.current=true;
   clearSetupToken(setupStorage);
   setSetupToken(null);
   if(result.state==='session-unknown')return result.state;
   if(result.state==='signed-in'){
    setUser(result.session.user);
    setCsrf(result.session.csrf_token);
    refresh();
   }else setLoginNotice('管理员已创建，请使用管理员账号登录。');
   setInitialized(true);
   return result.state;
  }finally{
   if(generation===authGeneration.current)setupInProgress.current=verifying;
  }
 }
 function resetComplete(result:unknown){
  const token=acceptResetResult(result,setupStorage);
  setupInProgress.current=false;setLoginNotice('');authGeneration.current++;knownInitialized.current=false;clearIdentity();setSetupToken(token);setInitialized(false);setBootError('');setBooting(false);setRevision(value=>value+1);
 }
 async function authenticate(generation=authGeneration.current){
  const response=await api<{user:User;csrf_token:string}>('/auth/me');
  if(generation===authGeneration.current){setUser(response.user);setCsrf(response.csrf_token);}
 }
 async function boot(){
  setupInProgress.current=false;setLoginNotice('');
  const generation=++authGeneration.current;setBooting(true);setBootError('');
  try{
   const status=await api<{initialized:boolean}>('/auth/status');
   if(generation!==authGeneration.current)return;
   knownInitialized.current=status.initialized;setInitialized(status.initialized);
   if(status.initialized){
    clearSetupToken(setupStorage);setSetupToken(null);
    try{await authenticate(generation);}catch(e){if(generation!==authGeneration.current)return;if((e as {status?:number}).status!==401)throw e;clearIdentity();}
   }else clearIdentity();
  }catch(e){if(generation===authGeneration.current)setBootError(errorText(e));}
  finally{if(generation===authGeneration.current)setBooting(false);}
 }
 async function checkInitialization(){
  if(setupInProgress.current)return;
  const generation=authGeneration.current;const status=await api<{initialized:boolean}>('/auth/status');
  if(generation!==authGeneration.current||knownInitialized.current===null||knownInitialized.current===status.initialized)return;
  authGeneration.current++;knownInitialized.current=status.initialized;
  clearIdentity();clearSetupToken(setupStorage);setSetupToken(null);setInitialized(status.initialized);setBooting(false);setBootError('');
 }
 useEffect(()=>{
  const openSetupLink=()=>{
   const hasToken=new URLSearchParams(window.location.hash.replace(/^#/, '')).has('setup_token');
   const token=consumeSetupLink(window.location,window.history,setupStorage);
   setSetupToken(current=>hasToken?token:token??current);void boot();
  };
  const expired=()=>{clearIdentity();clearSetupToken(setupStorage);setSetupToken(null);void boot();};
  const check=()=>{if(document.visibilityState==='visible')void checkInitialization().catch(()=>{/* A failed background check must not interrupt the form. */});};
  openSetupLink();window.addEventListener('hashchange',openSetupLink);window.addEventListener('session-expired',expired);window.addEventListener('focus',check);document.addEventListener('visibilitychange',check);
  return()=>{authGeneration.current++;window.removeEventListener('hashchange',openSetupLink);window.removeEventListener('session-expired',expired);window.removeEventListener('focus',check);document.removeEventListener('visibilitychange',check);};
 },[]);
 const connectionsQuery=useRemote<ConnectionList>(user?'/connections':null,revision);const connections=useMemo(()=>user?identifyConnections(listFrom<Connection>(connectionsQuery.data,'connections')):[],[user,connectionsQuery.data]);const connection=connections.find(c=>c.id===active);
 useEffect(()=>{if(!active&&connections.length)setActive(connections[0].id);else if(active&&connectionsQuery.data&&!connections.some(c=>c.id===active)){setActive(connections[0]?.id||'');dispatchResource({type:'reset'});}},[connectionsQuery.data,active]);
 const scope=user&&connection?workspaceIdentity(user,connection,database,collection):'empty';
 const contextScope=user&&connection?editIdentity(user,connection,'',''):'empty';
 const editScope=user&&connection?editIdentity(user,connection,database,collection):'empty';
 const contexts=useMemo(()=>connection?new ConnectionContexts({
  create:body=>postOperation(connectionPath(connection.id)+'/contexts',body),
  action:(id,action,confirmation)=>postOperation(connectionPath(connection.id)+'/contexts/'+pathPart(id)+'/action',{action,confirmation}),
  releaseTransaction:id=>responseFor(transactionReview(connection,id,'close')),
  status:()=>api(connectionPath(connection.id)+'/contexts'),
 }):null,[contextScope]);
 useEffect(()=>()=>contexts?.dispose(),[contexts]);
 useEffect(()=>{
  if(user&&connectionsQuery.data)drafts.prune(new Set([JSON.stringify(JSON.parse(globalScope).slice(0,6)),...connections.map(c=>JSON.stringify(JSON.parse(editIdentity(user,c,'','')).slice(0,6)))]));
 },[connectionsQuery.data,user?.id,user?.is_admin]);
 useEffect(()=>{
  const check=()=>{if(document.visibilityState==='visible')void contexts?.refresh();};
  const timer=window.setInterval(check,15000);
  window.addEventListener('focus',check);document.addEventListener('visibilitychange',check);
  return()=>{clearInterval(timer);window.removeEventListener('focus',check);document.removeEventListener('visibilitychange',check);};
 },[contexts]);
 useEffect(()=>{void contexts?.refresh();},[contexts,page]);
 useEffect(()=>{
  const update=()=>{document.documentElement.dataset.workspaceDirty=String(drafts.pending().length>0);document.documentElement.dataset.workspaceDrafts=JSON.stringify(drafts.pending());document.documentElement.dataset.workspaceLive=String(!!contexts?.hasLive);};
  const a=drafts.subscribe(update),b=contexts?.subscribe(update);update();
  const unprotect=protectWorkspace(()=>drafts.pending().length>0||!!contexts?.hasLive);
  return()=>{a();b?.();unprotect();};
 },[contexts,drafts]);
 async function leaveWorkspace(logout=false){
  if(contexts?.hasLive || logout&&drafts.pending().length){
   const allowed=await new Promise<boolean>(resolve=>{
    const dialog=confirmDialog({
     title:logout?'退出当前登录？':'切换连接？',
     content:<Space direction="vertical" style={{width:'100%'}}>{connection&&<ConnectionTarget connection={connection}/>}{contexts?.hasLive&&<span>当前工作台的会话与订阅将关闭，未提交的事务将回滚。</span>}{logout&&drafts.pending().length>0&&<><span>以下待处理编辑将在退出登录后清空。</span><PendingEditsList items={drafts.pending()} onReview={id=>{dialog.destroy();resolve(false);window.setTimeout(()=>void reviewPendingEdit(id),0);}}/></>}</Space>,
     okText:logout?'退出登录':'关闭上下文并切换',cancelText:'继续使用',autoFocusButton:'cancel',okButtonProps:{danger:true},onOk:()=>resolve(true),onCancel:()=>resolve(false),
    });
   });
   if(!allowed)return false;
  }
  await contexts?.release();return true;
 }

 useEffect(()=>()=>{if(scope!=='empty')reads.clear(scope);},[scope]);
 const metadata=connection?metadataScope(connection):'empty';
 const treeSession=useMemo(()=>{
  let session=treeSessions.current.get(metadata);
  if(!session){session={keys:new Set<string>(),scroll:0};treeSessions.current.set(metadata,session);}
  return session;
 },[metadata]);
 useEffect(()=>()=>{if(metadata!=='empty')reads.clear(metadata);},[metadata]);
 const databasesQuery=useRemote<unknown>(connection?connectionPath(connection.id)+'/databases':null,revision,{scope:metadata,refreshOnInvalidate:true});const databases=listFrom<Database>(databasesQuery.data,'databases');
 useEffect(()=>{if(connection&&!resource.initialized&&(databasesQuery.data!==undefined||databasesQuery.error))dispatchResource({type:'initialize',names:databases.map(d=>d.name)});},[connection,databasesQuery.data,databasesQuery.error,resource.initialized]);
 const access=usePermissions(connection,database,collection);
 const listAuthorized=!access.loading && !access.context.deployment?.directShardRestricted && access.report?.checks[0]?.has_database_grant!==false;
 const collectionsQuery=useRemote<CollectionListing>(connection&&resource.initialized&&listAuthorized?collectionPath(connection.id,database):null,revision,{scope:metadata,refreshOnInvalidate:true});const collections=listFrom<Collection>(collectionsQuery.data,'collections');

 const refresh=useCallback(()=>reads.invalidate(path=>path==='/connections'||isMetadataPath(path),true),[]);
 const refreshConnections=useCallback(async()=>{reads.invalidate(path=>path==='/connections');await reads.ensure('session','/connections');},[]);
 const selectDatabase=useCallback((value:string)=>{
  setIntent(undefined);setPicked(undefined);dispatchResource({type:'database',value});
 },[]);
 const [picked,setPicked]=useState<{scope:string;database:string;collection:string}>();
 const selectTarget=useCallback(({database,collection}:{database:string;collection:string})=>{
  setIntent(undefined);setPicked(undefined);dispatchResource({type:'target',database,collection});
 },[]);
 const selectCollection=useCallback((value:string)=>{
  setIntent(undefined);setPicked({scope:contextScope,database,collection:value});
  dispatchResource({type:'target',database,collection:value});
 },[contextScope,database]);
 const editResource=useCallback(()=>dispatchResource({type:'edit'}),[]);
 const navigatePage=useCallback((next:string)=>{workspaceRef.current?.beforeNavigate(next);setPage(next);if(window.matchMedia('(max-width: 991px)').matches)setCollapsed(true);},[]);
 function openSettings(){
  if(desktop)void desktop.runCommand('about').catch(()=>message.error('暂时无法打开软件信息，请重试。'));
  else setAboutOpen(true);
 }
 function selectSystemItem(key:string){
  if(key!=='settings'){navigatePage(key);return;}
  if(!narrow){openSettings();return;}
  // Let the drawer restore focus to its trigger before the modal takes focus.
  settingsAfterDrawer.current=true;
  setCollapsed(true);
 }
 function afterNavigationChange(visible:boolean){
  if(!visible&&settingsAfterDrawer.current){
   settingsAfterDrawer.current=false;
   openSettings();
  }
 }
 function openResource(intent:ResourceIntent){
  setIntent(intent);
  dispatchResource({type:'target',database:intent.database,collection:intent.collection});
  setPicked(intent.page==='documents'&&!intent.newQuery?{scope:contextScope,database:intent.database,collection:intent.collection}:undefined);
  navigatePage(intent.page);
 }
 function openConnection(id:string){
  if(switching.current)return;
  if(id===active){navigatePage('overview');return;}
  void selectConnection(id);
 }
 async function savedConnection(saved:Connection,enter:boolean){
  const generation=authGeneration.current;
  message.success('连接已保存');
  // Reuse the list invalidation from the successful POST/PUT. Do not retry the save.
  await reads.ensure('session','/connections');
  if(!enter||generation!==authGeneration.current)return;
  const snapshot=reads.snapshot('session','/connections');
  const current=listFrom<Connection>(snapshot.data,'connections').find(c=>c.id===saved.id);
  if(snapshot.error||snapshot.invalidated||!current||current.updated_at!==saved.updated_at){
   message.warning('连接已保存，请刷新列表核对最新配置后进入。');return;
  }
  openConnection(saved.id);
 }
 async function selectConnection(id:string){
  if(id===active||switching.current)return;
  switching.current=true;
  try{if(await leaveWorkspace()){
   // Another saved connection may just have changed this account's grants.
   reads.invalidate(path=>path.startsWith(connectionPath(id)+'/permissions'));
   setIntent(undefined);setPicked(undefined);setActive(id);dispatchResource({type:'reset'});navigatePage('overview');
  }}
  catch(e){message.error(errorText(e));}finally{switching.current=false;}
 }
 async function logout(){if(switching.current)return;switching.current=true;try{if(!await leaveWorkspace(true))return;await post('/auth/logout',{});clearIdentity();await checkInitialization();}catch(e){if((e as {status?:number}).status===401){clearIdentity();void boot();}else message.error(errorText(e));}finally{switching.current=false;}}
 const [accessEpoch,setAccessEpoch]=useState(0);
 const previousAccess=useRef<{scope:string;metadata:string;actions:string;grants?:string;checked:number}>();
 useLayoutEffect(()=>{
  if (!connection || !access.report) return;
  const {status,deployment,checks,resource_revision:grants,detected_at:checked}=access.report;
  const actions=JSON.stringify([status,deployment?.directShardRestricted,checks[0]]);
  const previous=previousAccess.current;
  if (previous?.metadata===metadata && checked<previous.checked) return;
  previousAccess.current={scope,metadata,actions,grants,checked};
  if (previous?.metadata===metadata && (previous.grants!==grants ||
      previous.scope===scope && previous.actions!==actions)) {
   setAccessEpoch(epoch=>epoch+1);
   const prefix=connectionPath(connection.id)+'/';
   reads.invalidate(path=>path.startsWith(prefix)&&(isMetadataPath(path)||path===prefix+'overview'),true,true);
   invalidateIndexes(connection.id);
  }
 },[access.report,connection,scope,metadata]);
 const menuItems=useMemo(()=>{
  const entry=(item:MainPage)=>{
   const reason=connection ? navigationRestriction(item.key,access) : '请先选择连接。';
   if(!reason)return {...item,icon:icons[item.key]};
   return {key:item.key,disabled:true,icon:<LockOutlined/>,
    label:<AccessHint placement="right" reason={reason} label={item.label}>{item.label}</AccessHint>};
  };
  return [entry(overview),...sections.map(({label,pages})=>({
   type:'group' as const,key:label,label,children:pages.map(entry),
  }))];
 },[connection,access]);
 const requestedKind=intent?.database===database&&intent.collection===collection?intent.kind:undefined;
 const collectionType=access.loading||collectionsQuery.loading||collectionsQuery.refreshing||collectionsQuery.invalidated ? undefined :
  !collectionsQuery.error && (collections.find(row=>row.name===collection)?.type || requestedKind) || 'unknown';
 const explicitSelection=!!collection&&picked?.scope===contextScope&&picked.database===database&&picked.collection===collection;
 const workspace=useMemo<Workspace|null>(()=>connection?{
  connection,database,collection,collectionType,explicitSelection,intent,accessEpoch,selectTarget,refresh,selectDatabase,navigate:navigatePage,
  openResources:()=>{showResources(true);setCollapsed(false);},
  selectCollection:name=>{selectCollection(name);navigatePage('documents');},
 }:null,[scope,collectionType,explicitSelection,intent,accessEpoch,selectTarget,refresh,selectDatabase,selectCollection,navigatePage]);
 useEffect(()=>bindPendingReview(async id=>{
  if(switching.current)return;
  switching.current=true;
  try {
  setPendingOpen(false);
  const target=drafts.group(id);
  if(!target){message.info('该编辑已处理或已清除');return;}
  if(drafts.hasUncachedEdits(id)){
   const allowed=await new Promise<boolean>(resolve=>confirmDialog({title:'离开当前编辑？',content:'当前表单中未缓存的输入将清空。',okText:'放弃并查看',cancelText:'继续编辑',okButtonProps:{danger:true},onOk:()=>resolve(true),onCancel:()=>resolve(false)}));
   if(!allowed)return;
  }
  const identity=JSON.parse(target.scope.split('\u001f')[0]) as unknown[];
  const cid=String(identity[2]);
  if(!drafts.accepts(id)||identity[0]!==user?.id || cid&&!connections.some(item=>item.id===cid&&JSON.stringify(JSON.parse(editIdentity(user!,item,'','')).slice(0,6))===JSON.stringify(identity.slice(0,6)))){message.info('当前无法访问该编辑所属的资源');return;}
  if(cid&&cid!==active){
   if(!await leaveWorkspace())return;
   if(!drafts.group(id)||!drafts.accepts(id)){message.info('该编辑已处理或已失去访问权限');return;}
   setIntent(undefined);setPicked(undefined);setActive(cid);dispatchResource({type:'reset'});
  }
  if(cid && target.page !== 'documents')selectTarget({database:String(identity[6]),collection:String(identity[7])});
  window.dispatchEvent(new Event('pending-edit-review'));
  navigatePage(target.page);
  if(!await drafts.review(id)){drafts.forgetGroup(id);message.info('该编辑已处理或暂时无法打开，请从对应页面查看');}
  } catch(error){message.error(errorText(error));} finally{switching.current=false;}
 }),[drafts,user,connections,active,contexts,page]);
 if(booting)return <div className="boot-screen"><Spin size="large"/><Typography.Text type="secondary">正在连接管理服务…</Typography.Text></div>;
 if(bootError)return <div className="boot-screen"><Alert type="error" showIcon message="无法连接管理服务" description={bootError}/><Button onClick={()=>void boot()}>重新连接</Button></div>;
 if(!user)return <Authentication key={initialized?'login':'setup'} initialized={initialized} setupToken={setupToken} onSetup={setup} notice={loginNotice} onReset={resetComplete} onStatusCheck={checkInitialization} onLogin={async()=>{await authenticate();setLoginNotice('');setInitialized(true);refresh();}}/>;

 let content:ReactNode;
 if(page==='connections')content=<Connections workspace={workspace} connections={connections} orderRevision={connectionsQuery.data?.order_revision} refreshing={connectionsQuery.loading||connectionsQuery.refreshing} loadError={connectionsQuery.error} isAdmin={user.is_admin} onRefresh={refresh} onOrderRefresh={refreshConnections} onSelect={openConnection} onSaved={savedConnection}/>;
 else if(page==='team'&&user.is_admin)content=<Team connections={connections}/>;
 else if(page==='audit'&&user.is_admin)content=<Audit current={connection?.id} connections={connections} onRefreshConnections={refreshConnections}/>;
 else if(!connection)content=<div className="empty-workspace"><div className="empty-icon"><DatabaseOutlined/></div><Typography.Title level={2}>从一个 MongoDB 连接开始</Typography.Title><Typography.Paragraph type="secondary">{user.is_admin?'添加连接后，即可浏览数据库、管理集群和运行原生命令。':'请联系平台管理员，为你分配需要访问的连接。'}</Typography.Paragraph>{user.is_admin&&<Button type="primary" size="large" onClick={()=>navigatePage('connections')}>管理连接</Button>}{connectionsQuery.error&&<Alert type="error" message={connectionsQuery.error}/>}</div>;
 else {
 content=null;
 }
 const sidebar=<nav id="workspace-navigation" className="sidebar-navigation" aria-label="工作台导航"><Brand compact/><div className="sidebar-section-label">当前连接</div><ConnectionPicker current={connection} connections={connections} select={selectConnection}/>
  {connection&&<div role="group" aria-label="侧栏内容" className="resource-modes">
   <button type="button" aria-pressed={!resources} onClick={()=>showResources(false)}>功能</button>
   <button type="button" aria-pressed={resources} onClick={()=>showResources(true)}>资源</button>
  </div>}
  {connection&&resources?(!collapsed&&<ResourceTree key={metadata} connection={connection}
    database={database} collection={collection} databases={databases} loading={databasesQuery.loading}
    error={databasesQuery.error} session={treeSession} open={openResource}/>):<>
  <div className="sidebar-main">
   <Menu theme="dark" mode="inline" selectedKeys={[page]} onClick={({key})=>navigatePage(key)} items={menuItems}/>
  </div>
  <div className="sidebar-bottom">
   <Menu theme="dark" mode="inline" selectedKeys={[page]} onClick={({key})=>selectSystemItem(key)}
    items={[{type:'group',key:'system',label:'系统管理',children:systemItems(user.is_admin).map(({key,label})=>({
     key,label,icon:systemIcons[key],'aria-haspopup':key==='settings'?'dialog':undefined,
    }))}]}/>
  </div>
  </>}
 </nav>;
 return <DraftStoreContext.Provider value={drafts}><ConnectionContextsContext.Provider value={contexts}><Layout className="workspace-layout">{narrow?<Drawer placement="left" width={280} title="工作台导航" open={!collapsed} onClose={()=>setCollapsed(true)} afterOpenChange={afterNavigationChange} rootClassName="mobile-navigation" styles={{body:{padding:0}}}>{sidebar}</Drawer>:<Layout.Sider width={240} collapsedWidth={0} collapsible collapsed={collapsed} onCollapse={setCollapsed} trigger={null} className="workspace-sidebar">{sidebar}</Layout.Sider>}
 <Layout><Layout.Header className="workspace-header"><Space className="workspace-heading"><Button type="text" aria-controls="workspace-navigation" aria-expanded={!collapsed} aria-label={collapsed?'展开导航':'收起导航'} icon={collapsed?<MenuUnfoldOutlined/>:<MenuFoldOutlined/>} onClick={()=>setCollapsed(v=>!v)}/>{connection?<ConnectionTarget connection={connection} header resource={['connections','team','audit'].includes(page)?undefined:[database,collection].filter(Boolean).join(' / ')}/>:<Typography.Text className="workspace-title">管理工作台</Typography.Text>}{connection?.read_only&&<Tag>只读保护</Tag>}</Space><Space className="workspace-account" size={8}>{connection&&<OperationRecords key={contextScope} connection={connection.id} name={connection.name}/>}{pending.length>0&&<Button className="pending-edits-trigger" onClick={()=>setPendingOpen(true)}>待处理 {pending.length} 项</Button>}<Dropdown menu={{items:[{key:'identity',label:user.is_admin?'平台管理员':'团队成员',disabled:true},{key:'logout',icon:<LogoutOutlined/>,label:'退出登录',onClick:logout}]}}><Button type="text" className="account-trigger" aria-label={user.username}><Space><Avatar size="small" style={{background:'#e1eee8',color:'#17694e'}}>{user.username.slice(0,1).toUpperCase()}</Avatar>{user.username}</Space></Button></Dropdown></Space></Layout.Header>
 {connection&&!['connections','team','audit'].includes(page)&&<ResourceToolbar key={contextScope} onEdit={editResource} database={database} collection={collection} databases={databases} collections={collections} limited={collectionsQuery.data?.has_more} loadingDatabases={databasesQuery.loading} loadingCollections={collectionsQuery.loading} refreshing={databasesQuery.refreshing||collectionsQuery.refreshing} error={databasesQuery.error||collectionsQuery.error} selectDatabase={selectDatabase} selectCollection={selectCollection} refresh={refresh}/>}

 <Layout.Content className="workspace-content"><ContextNotice navigate={()=>navigatePage('sessions')}/><PendingOwnerContext.Provider value={{}}><DraftScopeContext.Provider value={globalScope+'\u001f'+page}><div key={page}>{content}</div></DraftScopeContext.Provider></PendingOwnerContext.Provider>
 {workspace&&<PendingOwnerContext.Provider value={{connectionId:connection?.id,connectionName:connection?.name,database,collection}}>
   <DatabaseViewProvider key={contextScope} scope={contextScope}>
     <WorkspacePages key={contextScope} documentScope={contextScope} ref={workspaceRef} scope={editScope} readScope={scope} page={page} workspace={workspace}/>
   </DatabaseViewProvider>
 </PendingOwnerContext.Provider>}
 {!desktop&&<AboutDialog open={aboutOpen} onClose={()=>setAboutOpen(false)}/>}
 <SideDrawer title="待处理编辑" width={520} open={pendingOpen} onClose={()=>setPendingOpen(false)}><PendingEditsList items={pending} onReview={id=>void reviewPendingEdit(id)}/></SideDrawer></Layout.Content></Layout></Layout></ConnectionContextsContext.Provider></DraftStoreContext.Provider>;
}
