import { useLayoutEffect, useRef } from 'react';
import { Alert, Spin } from 'antd';
import { AppModal } from '../../shared/ui/overlays';
import { blocked } from '../../../shared/permissions';
import { connectionPath, pathPart, pretty } from '../../shared/api/api';
import { collectionPath, metadataScope, type CollectionListing } from '../../shared/api/resourceMetadata';
import { useRemote } from '../../shared/workspace/useRemote';
import { usePermissions } from '../../shared/workspace/usePermissions';
import { useIndexListing } from '../../shared/workspace/useIndexListing';
import { JsonPreview } from '../../shared/ui/JsonPreview';
import type { Connection } from '../../shared/types';
import { resourceKey, type Branch, type ResourceNode } from './treeModel';

interface LoaderProps {
  connection:Connection;
  database:string;
  publish:(key:string,branch?:Branch)=>void;
}

// Only expanded nodes subscribe. Unmounting cancels a read only when there are no other subscribers.
export function CollectionsLoader({connection,database,search,publish}:LoaderProps & {search?:string}) {
  const result=useRemote<CollectionListing>(collectionPath(connection.id,database,search),0,{
    scope:metadataScope(connection),refreshOnInvalidate:true,
  });
  const {data,loading,refreshing,error,invalidated,reload}=result;
  const key=resourceKey(database);
  useLayoutEffect(()=>{
    const busy=loading||refreshing||invalidated;
    publish(key,{
      items:error||invalidated?[]:data?.collections??[],busy,
      message:error?error+' · 重试':data?.restricted?'无可见资源':data?.has_more?'已达 10,000 项，请按库查找':undefined,
      action:error?reload:undefined,
    });
    return ()=>publish(key);
  },[key,publish,data,error,loading,refreshing,invalidated,reload]);
  return null;
}

export function IndexLoader({connection,database,collection,kind,publish}:LoaderProps & {collection:string;kind?:string}) {
  const {operations}=usePermissions(connection,database,collection);
  const permission=operations.listIndexes;
  const result=useIndexListing(connection,database,collection,permission,kind);
  const {data,contextId,incomplete,reason,loading,error}=result;
  const latest=useRef(result);latest.current=result;
  const key=resourceKey(database,collection,'indexes');
  useLayoutEffect(()=>{
    const manual=!data && permission.state!=='available';
    publish(key,{
      busy:loading||permission.state==='checking'||!manual&&!data&&!error,
      items:(data??[]).map(item=>({name:String(item.name)})),
      message:reason||(error?error+' · 重试':incomplete?'列表不完整 · 刷新':
        contextId?'读取下一批索引':manual?'权限未确认 · 手动加载':undefined),
      action:reason||loading?undefined:contextId?()=>void latest.current.next():
        error||incomplete||manual?()=>void latest.current.refresh():undefined,
    });
    return ()=>publish(key);
  },[key,publish,permission.state,data,contextId,incomplete,reason,loading,error]);
  return null;
}

export function ViewDefinition({connection,node,close}:{connection:Connection;node:ResourceNode;close:()=>void}) {
  const {operations}=usePermissions(connection,node.database,node.collection);
  const denied=blocked(operations.listCollections);
  const info=useRemote<CollectionListing>(denied?null:
    connectionPath(connection.id)+'/databases/'+pathPart(node.database)+'/collections',0,
    {scope:metadataScope(connection),refreshOnInvalidate:true});
  const view=info.data?.collections.find(item=>item.name===node.name&&item.type==='view');
  const reason=denied||info.error||(info.data?.names_only?'查看定义需要此库的 listCollections 权限。':undefined);
  return <AppModal title={'视图定义 · '+node.database+'.'+node.name} open footer={null} onCancel={close}>
    {info.loading||info.refreshing||operations.listCollections.state==='checking'?<Spin/>:
      reason||!view?.options?<Alert type="info" message={reason||'未获取到视图定义，请刷新资源。'}/>:
      <JsonPreview label="视图定义" value={pretty(view.options)}/>}
  </AppModal>;
}
