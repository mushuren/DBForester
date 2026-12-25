import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { blocked, type Decision } from '../../../shared/permissions';
import { connectionPath, hasSession, loginGeneration, post, postOperation } from '../api/api';
import { autoListIndexes, IndexListing, listings, type IndexSnapshot } from '../api/indexListings';
import type { Connection, Execution } from '../types';
import { usePageActive } from './activity';

function acquire(connection:Connection,database:string,collection:string,state:string) {
  const generation=loginGeneration();
  const revision=connection.runtime_revision;
  const key=JSON.stringify([connection.id,database,collection,generation,revision??connection.updated_at,connection.role,connection.read_only,state]);
  const cached=listings.get(key);
  if(cached)return cached;
  for(const [id,entry] of listings){
    if(listings.size<64)break;
    if(!entry.observed){entry.closeCursor();listings.delete(id);}
  }
  const base=connectionPath(connection.id);
  const path=(id:string)=>base+'/contexts/'+encodeURIComponent(id)+'/action';
  const entry=new IndexListing(id=>{
    if(generation!==loginGeneration())throw new Error('登录状态已变化');
    return id ? postOperation<Execution>(path(id),{action:'next'}) :
      postOperation<Execution>(base+'/execute',{database,command:{listIndexes:collection},mode:'operation',connection_revision:revision});
  },id=>{
    if(hasSession()&&generation===loginGeneration())void post(path(id),{action:'close'}).catch(()=>{});
  });
  listings.set(key,entry);
  return entry;
}

const empty:IndexSnapshot={loading:false,revision:0};
const idle=()=>()=>{};
export function useIndexListing(connection:Connection,database:string,collection:string,decision:Decision,type?:string) {
  const visible=usePageActive();
  const reason=type==='view'?'视图没有独立索引，请查看源集合。':blocked(decision);
  const active=visible && !!database && !!collection && !reason;
  const entry=useMemo(()=>active?acquire(connection,database,collection,decision.state):undefined,
    [active,connection,database,collection,decision.state]);
  const snapshot=useSyncExternalStore(entry?.subscribe??idle,entry?.snapshot??(()=>empty));
  const auto=autoListIndexes(decision.state,type);
  useEffect(()=>{if(auto)void entry?.load();},[entry,auto,snapshot.revision]);
  return {...snapshot,reason,refresh:()=>entry?.load('refresh'),next:()=>entry?.load('next'),closeCursor:entry?.closeCursor};
}
