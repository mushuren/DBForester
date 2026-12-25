import { useCallback, useEffect, useMemo } from 'react';
import { connectionPath, loginGeneration } from '../api/api';
import { reads } from '../api/queries';
import { usePageActive } from './activity';
import { permissionModel, permissionPath } from './permissionModel';
import { useRemote } from './useRemote';
import type { Connection } from '../types';
import { decide, type PermissionReport, type ResourceRef, type Rule } from '../../../shared/permissions';

export function usePermissions(connection?: Connection, database='', collection='', node='', related?: ResourceRef[]) {
  const active = usePageActive();
  const scope = JSON.stringify(['permissions',loginGeneration(),connection?.id,
    connection?.runtime_revision ?? connection?.updated_at,connection?.role,connection?.read_only]);
  const path = connection ? permissionPath(connection.id,{database,collection,node,related}) : null;
  const query = useRemote<PermissionReport>(path,0,{scope,refreshOnInvalidate:true});
  const pending = query.loading || query.refreshing || query.invalidated;
  const expired = !!(active && path && query.data && !query.error && !reads.fresh(scope,path));
  const model = useMemo(() => permissionModel(connection,{database,collection,node},query.data,pending||expired,query.error),
    [connection,database,collection,node,query.data,pending,expired,query.error]);

  useEffect(()=>{
    if (!active || !path || pending) return;
    const check = () => {
      if (!document.hidden && !reads.fresh(scope,path)) void reads.ensure(scope,path);
    };
    const timer = window.setTimeout(check,query.error?60000:Math.max(50,reads.remaining(scope,path)));
    document.addEventListener('visibilitychange',check);
    return ()=>{window.clearTimeout(timer);document.removeEventListener('visibilitychange',check);};
  },[path,scope,active,pending,query.updatedAt,query.error]);

  useEffect(()=>{
    // A newer runtime is deliberately excluded from model.report. Use the
    // fresh response only to synchronize the connection list, never its grants.
    const current=query.data;
    if (!active || !connection || !current || pending || expired || query.error ||
        current.connection_id!==connection.id) return;
    if (current.runtime_revision!==(connection.runtime_revision??connection.updated_at) ||
        current.role!==connection.role || current.read_only!==!!connection.read_only)
      void reads.ensure('session','/connections');
  },[connection?.id,connection?.role,connection?.read_only,connection?.runtime_revision,
    connection?.updated_at,query.data,query.error,pending,expired,active]);

  const refresh = useCallback(async()=>{
    if (!connection || !path || !active) return;
    const generation=loginGeneration();
    reads.invalidate((candidate,s)=>s===scope && candidate===path);
    await reads.ensure(scope,path,0,path+(path.includes('?')?'&':'?')+'refresh=true');
    if (loginGeneration() !== generation) return;
    const prefix = connectionPath(connection.id)+'/permissions';
    reads.invalidate((p,s)=>p.startsWith(prefix) && (s!==scope || p!==path),true);
  },[active,connection,path,scope]);
  const check = useCallback((rule:Rule)=>decide(model.context,rule),[model.context]);
  return useMemo(()=>({...model,check,refresh,loading:pending||expired}),[model,check,refresh,pending,expired]);
}
export type Access = ReturnType<typeof usePermissions>;
