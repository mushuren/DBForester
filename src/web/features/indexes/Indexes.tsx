import { FailureAlert, useErrorLocation } from '../../shared/ui/FailureAlert';
import { usePendingEdit,usePendingReview } from '../../shared/workspace/pendingEdits';
import { usePermissions } from '../../shared/workspace/usePermissions';
import { AccessButton } from '../../shared/ui/AccessButton';
import { blocked } from '../../../shared/permissions';
import { PlusOutlined } from '@ant-design/icons';
import { Alert,Button,Card,Empty,Input,Space,Table } from 'antd';
import { AppModal } from '../../shared/ui/overlays';
import { useEffect,useMemo,useRef,useState } from 'react';
import { parseJson,pretty } from '../../shared/api/api';
import type { JsonObject,Workspace } from '../../shared/types';
import { JsonEditor,JsonPreview,PageHeading,PermissionNote,ResultView,WriteNotice } from '../../shared/ui/components';
import { useJsonDraft,usePageLeave,useVisibleValue } from '../../shared/workspace/activity';
import { useDraftState } from '../../shared/workspace/draftState';
import { useIndexListing } from '../../shared/workspace/useIndexListing';
import { useCommand } from '../../shared/workspace/useCommand';

export default function Indexes({connection,database,collection,collectionType,intent}:Workspace) {
 const cmd=useCommand(connection);
 const [open,setOpen]=useState(false);
 const [name,setName,resetName,,nameField]=useDraftState('name','');
 const [key,setKey,resetKey,keyField]=useJsonDraft('key','{\n  "field": 1\n}');
 const [options,setOptions,resetOptions,optionsField]=useJsonDraft('options','{}');
 const pending=usePendingEdit({key:'create',label:'创建索引',fields:[nameField,keyField,optionsField]});
 usePendingReview(()=>{setOpen(true);return true;});
 const {operations}=usePermissions(connection,database,collection);
 const listing=useIndexListing(connection,database,collection,operations.listIndexes,collectionType);
 const location=useErrorLocation(open&&!cmd.feedback?cmd.error:undefined);
 const busy=cmd.loading||listing.loading;

 async function changeIndex(command:JsonObject,creating=false){
  if(blocked(command.createIndexes?operations.createIndex:command.dropIndexes?operations.dropIndex:operations.collMod))return false;
  if(!await cmd.run(database,command,{...(creating?pending.commandOptions():{})}))return false;
  // The shared listing is invalidated on the confirmed structural change.
  return true;
 }
 async function create(){
  try{
   if(!name.trim())throw new Error('请输入索引名称');
   if(await changeIndex({createIndexes:collection,indexes:[{...parseJson<JsonObject>(options,'索引选项'),key:parseJson(key,'索引键'),name}]},true)){
    setOpen(false);resetName();resetKey();resetOptions();
   }
  }catch(e){cmd.setError(e);}
 }
 usePageLeave(()=>setOpen(false));
 const visibleIndexes=useVisibleValue(listing.data);
 const rows=useMemo(()=>visibleIndexes?.map(row=>({...row,preview:pretty(row)} as JsonObject & {preview:string})),[visibleIndexes]);
 const requested=intent?.page==='indexes'&&intent.database===database&&intent.collection===collection?intent.index:undefined;
 const focus=useRef<HTMLDivElement>(null);
 const [page,setPage]=useState(1);
 const located=requested?rows?.findIndex(row=>row.name===requested)??-1:-1;
 useEffect(()=>{
  if(located<0)return;
  setPage(Math.floor(located/10)+1);
  const id=requestAnimationFrame(()=>focus.current?.querySelector('.index-current')?.scrollIntoView({block:'nearest'}));
  return ()=>cancelAnimationFrame(id);
 },[located,intent]);
 if(!collection)return <Empty description="请先选择集合"/>;
 return <>
  <PageHeading title="索引管理" extra={<>
   <AccessButton decision={operations.listIndexes} reason={listing.reason} loading={listing.loading} disabled={cmd.loading} onClick={()=>void listing.refresh()}>{listing.data?'刷新索引':'加载索引'}</AccessButton>
   <AccessButton decision={operations.createIndex} reason={collectionType==='view'?listing.reason:undefined} type="primary" icon={<PlusOutlined/>} disabled={busy} onClick={()=>{cmd.clearFeedback();setOpen(true);}}>创建索引</AccessButton>
  </>}/>
  <PermissionNote connection={connection} admin/>
  {listing.reason&&<Alert type="info" message={listing.reason}/>}
  {!listing.reason&&listing.loading&&!rows&&<Alert type="info" message="正在加载索引"/>}
  {!listing.reason&&!listing.loading&&!rows&&!listing.error&&<Alert type="info" message="尚未加载索引，可手动加载。"/>}
  {listing.incomplete&&<Alert type="warning" message="当前展示上次读取的索引，列表可能不完整，请刷新。"/>}
  {listing.error&&<FailureAlert title="索引列表加载失败" error={listing.error} feedback={listing.feedback}
    action={!blocked(operations.listIndexes)&&<Button size="small" disabled={busy} onClick={()=>void listing.refresh()}>重新加载</Button>}/>}
  {rows!==undefined&&<Card title="索引列表" extra={listing.contextId&&<Space wrap>
   <AccessButton decision={operations.listIndexes} disabled={busy} onClick={()=>void listing.next()}>读取下一批索引</AccessButton>
   <Button disabled={busy} onClick={listing.closeCursor}>关闭索引游标</Button>
  </Space>}>
   <div ref={focus}>
   <Table rowKey="name" rowClassName={row=>requested&&row.name===requested?'index-current':''}
    pagination={{current:Math.min(page,Math.ceil(rows.length/10)||1),pageSize:10,showSizeChanger:false,onChange:setPage}} loading={listing.loading} dataSource={rows} columns={[
    {title:'索引名称',dataIndex:'name'},
    {title:'定义',render:(_,row)=><JsonPreview label="索引定义" value={row.preview}/>},
    {title:'操作',render:(_,row)=><Space>
     <AccessButton decision={operations.collMod} disabled={busy||listing.incomplete||row.name==='_id_'} onClick={()=>void changeIndex({collMod:collection,index:{name:row.name,hidden:!row.hidden}})}>{row.hidden?'显示':'隐藏'}</AccessButton>
     <AccessButton decision={operations.dropIndex} danger disabled={busy||listing.incomplete||row.name==='_id_'} onClick={()=>void changeIndex({dropIndexes:collection,index:row.name})}>删除</AccessButton>
    </Space>}
   ]}/></div>
  </Card>}
  <Space className="section-actions">
   <AccessButton decision={operations.indexStats} disabled={busy} onClick={()=>cmd.run(database,{aggregate:collection,pipeline:[{$indexStats:{}}],cursor:{}})}>索引使用统计</AccessButton>
   <AccessButton decision={operations.validate} disabled={busy} onClick={()=>cmd.run(database,{validate:collection})}>验证集合与索引</AccessButton>
  </Space>
  <ResultView outcome={cmd.outcome} writeErrors={cmd.writeErrors} contextId={cmd.contextId} onNext={cmd.next} onClose={cmd.closeCursor} result={cmd.result} feedback={cmd.feedback} error={cmd.error} loading={cmd.loading}/>
  <AppModal destroyOnClose title="创建索引" open={open} onCancel={()=>{if(!busy){resetName();resetKey();resetOptions();pending.clear();setOpen(false);}}} onOk={create} okButtonProps={{disabled:!!blocked(operations.createIndex)}} confirmLoading={busy} width={800} okText="创建">
   {blocked(operations.createIndex)&&<Alert type="warning" message={blocked(operations.createIndex)}/>}
   <label>索引名称<Input disabled={busy} value={name} onChange={e=>setName(e.target.value)} placeholder="例如：created_at_desc"/></label>
   <JsonEditor readOnly={busy} label="索引键（支持复合、文本、地理位置、哈希等原生类型）" value={key} {...(cmd.error.startsWith('索引键')?location.editor:{})} onChange={v=>{if(location.action)cmd.setError('');setKey(v);}} height={180}/>
   <JsonEditor readOnly={busy} label="选项（例如 unique、expireAfterSeconds、partialFilterExpression、collation）" value={options} {...(cmd.error.startsWith('索引选项')?location.editor:{})} onChange={v=>{if(location.action)cmd.setError('');setOptions(v);}} height={180}/>
   <WriteNotice action={location.action} feedback={cmd.feedback} error={cmd.error} outcome={cmd.outcome} result={cmd.result}/>
  </AppModal>
 </>;
}
