import { RemovalFiles } from './RemovalFiles';
import type {RemovalInventory} from '../../../shared/managed-files';
import { ConnectionTarget, EnvironmentTag } from '../../shared/ui/ConnectionTarget';
import { useFailure } from '../../shared/workspace/useFailure';
import ConnectionForm from './ConnectionForm';
import { removeReview } from '../../../shared/admin-confirmation';
import { useReview } from '../../shared/ui/TargetInput';
import { feedbackFor } from '../../shared/api/feedback';
import { FailureAlert } from '../../shared/ui/FailureAlert';
import { TestAccess } from '../../shared/ui/AccessSummary';
import { ConnectionTests } from './connectionTests';
import { useEffect, useReducer, useRef, useState } from 'react';
import { Alert, Button, Card, Space, Table, Tag, Typography } from 'antd';
import { ApiOutlined, HolderOutlined, DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';
import { api, connectionPath, errorText, post } from '../../shared/api/api';
import { PageHeading, RoleTag } from '../../shared/ui/components';
import type { Connection } from '../../shared/types';
import { useConnectionSort } from './useConnectionSort';
interface Props {
 workspace?:{connection:Connection;database:string;collection:string}|null;
 connections:Connection[];orderRevision?:number;refreshing:boolean;loadError:string;isAdmin:boolean;
 onRefresh:()=>void;onOrderRefresh:()=>Promise<void>;onSelect:(id:string)=>void;
 onSaved:(connection:Connection,enter:boolean)=>void;
}
export default function Connections({workspace,connections,orderRevision,refreshing,loadError,isAdmin,onRefresh,onOrderRefresh,onSelect,onSaved}:Props) {
 const ask=useReview(JSON.stringify(connections.map(c=>[c.id,c.updated_at])));
 const pending=useRef(false),alive=useRef(true),orderPending=useRef(false);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 const [editing,setEditing]=useState<Connection|null>();
 const [error,setError,feedback]=useFailure();
 const [probes]=useState(()=>new ConnectionTests());
 const [,refreshProbes]=useReducer(n=>n+1,0);
 useEffect(()=>probes.prune(connections),[connections]);
 const probe=probes.current(connections);
 const subject=probe && connections.find(c=>c.id===probe.id);
 const [moving,setMoving]=useState(false);const [orderError,setOrderError]=useState('');
 const orderDisabled=moving||refreshing||!!loadError||orderRevision===undefined;
 const sorting=useConnectionSort({items:connections,revision:JSON.stringify([orderRevision,connections.map(c=>[c.id,c.updated_at,c.name,c.role,c.read_only])]),disabled:orderDisabled||!isAdmin,onCommit:saveOrder});
 async function saveOrder(identifiers:string[]) {
  if(orderPending.current||orderDisabled||!isAdmin)return;
  orderPending.current=true;setMoving(true);setOrderError('');
  try {
   await api('/connections/order',{method:'PUT',body:JSON.stringify({connection_ids:identifiers,revision:orderRevision})});
   if(alive.current)await onOrderRefresh();
  }catch(e){
   if(alive.current&&!(e instanceof DOMException&&e.name==='AbortError')){
    setOrderError(errorText(e));
    // A failed response may still have committed; read the authoritative list without retrying the write.
    await onOrderRefresh();
   }
  }finally{orderPending.current=false;if(alive.current)setMoving(false);}
 }
 function edit(connection:Connection|null) {setError('');setEditing(connection);}
 async function test(connection:Connection) {
  const request=probes.begin(connection),started=performance.now();
  setError('');refreshProbes();
  try {
   const data=await post(connectionPath(connection.id)+'/test',{});
   probes.finish(request,{data,elapsed:Math.round(performance.now()-started)});
  } catch(e) {
   probes.finish(request,{error:errorText(e),feedback:feedbackFor(e)});
  } finally {
   if(alive.current)refreshProbes();
  }
 }
 async function remove(connection:Connection) {
  if(pending.current)return;
  pending.current=true;setError('');
  try{
   const {inventory,revision}=await api<{inventory:RemovalInventory;revision:number}>(connectionPath(connection.id)+'/removal-review');
   if(!alive.current)return;
   if(connection.updated_at!==revision)throw new Error('连接已变化，请刷新后重新核对。');
   const confirmation=await ask(removeReview(connection,inventory),<>
     <ConnectionTarget connection={connection}/>
     {inventory.count>0&&<RemovalFiles cid={connection.id} inventory={inventory}/>}
   </>,'我已核对这些文件，并确认随连接一并永久删除。');
   await api(connectionPath(connection.id),{method:'DELETE',body:JSON.stringify({confirmation})});
   onRefresh();
  }catch(e){if(!(e instanceof Error&&e.message==='已取消'))setError(e);}
  finally{pending.current=false;}
 }
 return <><PageHeading title="连接管理" extra={isAdmin&&<Button type="primary" icon={<PlusOutlined/>} onClick={()=>edit(null)}>新建连接</Button>}/>
 {(orderError||loadError)&&<Alert className="connection-order-error" type="error" showIcon closable={!loadError} onClose={()=>setOrderError('')} message={loadError||orderError} action={loadError&&<Button size="small" onClick={()=>void onOrderRefresh()}>重新加载</Button>}/>}
 <Card><div ref={sorting.root} aria-busy={moving}>
 <span className="connection-sort-sr" id={sorting.instructionsId}>按空格开始排序，上下方向键调整位置，Enter 保存，Esc 取消。</span>
 <span className="connection-sort-sr" role="status" aria-live="polite">{moving?'正在保存连接顺序。':loadError||orderError||sorting.announcement}</span>
 <Table className="connection-table" rowKey="id" dataSource={connections} pagination={false} onRow={c=>sorting.row(c.id)} columns={[
  ...(isAdmin?[{title:'排序',key:'order',width:64,render:(_:unknown,c:Connection)=><Button {...sorting.handle(c.id)} type="text" className="connection-drag-handle" aria-label={'拖动连接 '+c.name} title="拖动排序" icon={<HolderOutlined/>}/>}]:[]),
  {title:'连接名称',dataIndex:'name',render:(_,c,index)=><div className="connection-name"><EnvironmentTag value={c.environment}/><Button type="link" onClick={()=>onSelect(c.id)}>{c.name}</Button>{'displayId' in c&&<code>#{String(c.displayId)}</code>}{index===0&&<Tag color="green">默认</Tag>}</div>},
  {title:'连接地址',dataIndex:'target_address',render:v=><Typography.Text code>{v||'已配置'}</Typography.Text>},
  {title:'权限',render:(_,c)=><Space><RoleTag role={c.role}/>{c.read_only&&<span>只读保护</span>}</Space>},
  {title:'操作',render:(_,c)=><Space><Button icon={<ApiOutlined/>} loading={probe?.id===c.id&&!probe.finishedAt} onClick={()=>test(c)}>测试</Button>{isAdmin&&<><Button aria-label="编辑连接" icon={<EditOutlined/>} onClick={()=>edit(c)}/><Button danger aria-label="移除连接" icon={<DeleteOutlined/>} onClick={()=>remove(c)}/></>}</Space>}
 ]} locale={{emptyText:'还没有连接，添加 MongoDB URI 即可开始'}}/></div></Card>
 {error&&editing===undefined&&<FailureAlert error={error} feedback={feedback} title="删除连接未完成"/>}
 {probe&&subject&&<section aria-label="连接测试">
  <Space wrap className="section-actions">
   <ConnectionTarget connection={subject}/>
   <Tag color={!probe.finishedAt?'processing':probe.error?'error':'success'}>{!probe.finishedAt?'测试中':probe.error?'测试失败':'测试成功'}</Tag>
   {probe.finishedAt&&<time dateTime={new Date(probe.finishedAt).toISOString()}>{new Date(probe.finishedAt).toLocaleTimeString()}</time>}
  </Space>
  {probe.error&&<FailureAlert title="无法连接 MongoDB" error={probe.error} feedback={probe.feedback}
    action={<Button size="small" onClick={()=>test(subject)}>重新测试</Button>}/>}
  {!!probe.finishedAt&&!!probe.data&&<TestAccess key={subject.id} connection={subject} raw={probe.data} elapsed={probe.elapsed}
    database={workspace?.connection.id===subject.id?workspace.database:''}
    collection={workspace?.connection.id===subject.id?workspace.collection:''}/>}
 </section>}
 {isAdmin&&editing!==undefined&&<ConnectionForm connections={connections} editing={editing} revision={connections.find(c=>c.id===editing?.id)?.updated_at}
  onCancel={()=>setEditing(undefined)} onSaved={(saved,enter)=>{setEditing(undefined);onSaved(saved,enter);}}/>}
 </>;
}
