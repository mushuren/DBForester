import { forwardRef, memo, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DraftScopeContext } from '../shared/workspace/draftState';
import { PageActivity } from '../shared/workspace/pageActivity';
import { PageActivityContext, ReadScopeContext } from '../shared/workspace/activity';
import type { Workspace } from '../shared/types';
import Overview from '../features/overview/Overview';
import Databases from '../features/databases/Databases';
import Documents from '../features/documents/Documents';
import Indexes from '../features/indexes/Indexes';
import Principals from '../features/principals/Principals';
import Cluster from '../features/cluster/Cluster';
import Catalog from '../features/catalog/Catalog';
import Tools from '../features/tools/Tools';
import Sessions from '../features/sessions/Sessions';
import GridFS from '../features/gridfs/GridFS';
const definitions={overview:Overview,databases:Databases,documents:Documents,indexes:Indexes,
  principals:Principals,cluster:Cluster,catalog:Catalog,sessions:Sessions,gridfs:GridFS,tools:Tools};
type Page=keyof typeof definitions;
export interface WorkspaceHandle { beforeNavigate:(next:string)=>void }

const Panel=memo(function Panel({name,scope,active,activity,children}:{name:string;scope:string;active:boolean;activity:PageActivity;children:ReactNode}) {
  const position=useRef({x:0,y:0});
  useLayoutEffect(()=>activity.onLeave(()=>{position.current={x:window.scrollX,y:window.scrollY};}),[activity]);
  useLayoutEffect(()=>{
    activity.alive=true;activity.setActive(active);
    if(active)window.scrollTo(position.current.x,position.current.y);
  },[activity,active]);
  useLayoutEffect(()=>()=>activity.dispose(),[activity]);
  return <div data-workspace-page={name} hidden={!active} aria-hidden={!active}>
    <PageActivityContext.Provider value={activity}><DraftScopeContext.Provider value={scope+'\u001f'+name}>{children}</DraftScopeContext.Provider></PageActivityContext.Provider>
  </div>;
});

export default forwardRef<WorkspaceHandle,{workspace:Workspace;page:string;scope:string;readScope:string;documentScope:string}>(function WorkspacePages({workspace,page,scope,readScope,documentScope},ref){
  const [visited,setVisited]=useState<Page[]>([]);
  // Resource-bound pages remount when the toolbar changes. Document tabs own their targets.
  const [resource,setResource]=useState(scope);
  if(scope!==resource){
    setResource(scope);
    setVisited(visited.filter(key=>key==='documents'));
  }
  const activities=useRef(new Map<Page,PageActivity>());
  const current=useRef(page);current.current=page;
  useImperativeHandle(ref,()=>({beforeNavigate(next){
    if(next!==current.current){
      activities.current.get(current.current as Page)?.setActive(false);
      activities.current.get(next as Page)?.setActive(true);
      current.current=next;
    }
  }}),[]);
  const elements=useMemo(()=>Object.fromEntries(Object.entries(definitions).map(([key,Component])=>[key,<Component {...workspace}/>])) as Record<Page,ReactNode>,[workspace]);
  useLayoutEffect(()=>{
    if(!(page in definitions)||visited.includes(page as Page))return;
    let second=0;
    // Let the selected menu and placeholder paint before mounting a new page.
    const first=requestAnimationFrame(()=>{second=requestAnimationFrame(()=>{
      const key=page as Page;
      activities.current.set(key,new PageActivity(false));
      setVisited(previous=>previous.includes(key)?previous:[...previous,key]);
    });});
    return()=>{cancelAnimationFrame(first);cancelAnimationFrame(second);};
  },[page,visited]);
  return <ReadScopeContext.Provider value={readScope}>
    {page in definitions&&!visited.includes(page as Page)&&<div className="page-loading" role="status">正在打开页面…</div>}
    {visited.map(key=><Panel key={key} name={key} scope={key==='documents'?documentScope:scope} active={page===key} activity={activities.current.get(key)!}>{elements[key]}</Panel>)}
  </ReadScopeContext.Provider>;
});
