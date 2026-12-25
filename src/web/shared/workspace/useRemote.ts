import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { ReadScopeContext, usePageActive, usePageActivity } from './activity';
import { reads } from '../api/queries';
import { readFreshness } from '../api/readCache';
const idle={data:undefined,error:'',feedback:undefined,pending:false,updatedAt:0,invalidated:false};
const noop=()=>()=>{};
export function useRemote<T>(path:string|null,refreshKey=0,options:{active?:boolean;staleTime?:number;scope?:string;refreshOnInvalidate?:boolean}={}) {
  const pageActive=usePageActive(), contextScope=useContext(ReadScopeContext);
  const active=pageActive&&options.active!==false;
  const activity=usePageActivity(),enabled=useRef(active),mounted=useRef(true);enabled.current=active;
  useLayoutEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const scope=path==='/catalog'||path==='/connections'?'session':options.scope??contextScope;
  const staleTime=options.staleTime??(path?readFreshness(path):0);
  const snapshot=useCallback(()=>path?reads.snapshot(scope,path):idle,[scope,path]);
  const subscribe=useCallback((listener:()=>void)=>path&&active?reads.subscribe(scope,path,listener):noop(),[scope,path,active]);
  const state=useSyncExternalStore(subscribe,snapshot);
  const previousRefresh=useRef({scope,path,refreshKey});
  useEffect(()=>{
    const previous=previousRefresh.current; previousRefresh.current={scope,path,refreshKey};
    if(path&&previous.path===path&&previous.scope===scope&&previous.refreshKey!==refreshKey) reads.invalidate((p,s)=>p===path&&s===scope);
    if(active&&path) void reads.ensure(scope,path,staleTime);
  },[active,path,scope,refreshKey,staleTime]);
  // A command started elsewhere can finish while this view is already active.
  useEffect(()=>{
    if(options.refreshOnInvalidate&&active&&path&&state.invalidated&&!state.pending)void reads.ensure(scope,path,staleTime);
  },[options.refreshOnInvalidate,active,path,scope,staleTime,state.invalidated,state.pending]);
  const reload=useCallback(()=>{
    if(!path)return;
    reads.invalidate((p,s)=>p===path&&s===scope);
    // A submitted operation may finish after navigation and call its old reload.
    if(mounted.current&&enabled.current&&(!activity||activity.alive&&activity.active))void reads.ensure(scope,path,staleTime);
  },[activity,path,scope,staleTime]);
  return {updatedAt:state.updatedAt,invalidated:state.invalidated,data:state.data as T|undefined,error:state.error,feedback:state.feedback,loading:!!path&&active&&state.data===undefined&&!state.error,
    refreshing:state.data!==undefined&&state.pending,reload};
}
