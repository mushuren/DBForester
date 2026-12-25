import { Alert,Button,Card,Input,Select,Space,Table,Tag,Typography } from 'antd';
import { SideDrawer } from '../../shared/ui/overlays';
import { ReloadOutlined } from '@ant-design/icons';
import { useCursorPage,TimeFilter } from '../../shared/ui/PagedList';
import { listQuery,type Filters } from '../../shared/ui/listFilters';
import { EnvironmentTag } from '../../shared/ui/ConnectionTarget';
import { statusPresentation } from '../../shared/ui/presentation';
import { useMemo,useState } from 'react';
import { listFrom,pretty } from '../../shared/api/api';
import { JsonPreview,PageHeading } from '../../shared/ui/components';
import { StatusTag } from '../../shared/ui/StatusTag';
import { auditActionLabel,resolveDisplayName } from '../../shared/ui/presentation';
import { useRemote } from '../../shared/workspace/useRemote';
import type { Connection,JsonObject,User } from '../../shared/types';

function Identity({id,label}:{id:unknown;label:string}){
 const value=id===null||id===undefined?'':String(id);
 return <Typography.Text title={value||undefined} copyable={value?{text:value,tooltips:['复制 ID','已复制']}:false}>{label}</Typography.Text>;
}
const decisions:Record<string,[string,string]>={
 active:['进行中','blue'],committed:['已提交','green'],rolled_back:['已回滚','default'],
 failed:['结束失败','red'],unknown:['待核对','orange'],
};
const reasons:Record<string,string>={
 explicit_commit:'主动提交',explicit_abort:'主动回滚',close:'关闭会话',command:'事务内命令结果不明',
 timeout:'超时回收',logout:'退出登录',connection_changed:'连接配置变更',connection_removed:'移除连接',
 member_changed:'成员变更',grant_changed:'授权变更',shutdown:'服务关闭',restart:'服务中断后恢复',
};
type Label=Pick<Connection,'name'|'environment'>;
type Facets={labels?:(Label&{id:string})[]; actions:string[]; actors:string[]; connections:string[]; outcomes:string[]};
type Page={records:JsonObject[]; facets?:Facets; next_cursor?:string; first_cursor?:string};
const commands: Record<string,string>={
 find:'查询文档',insert:'插入文档',update:'更新文档',delete:'删除文档',aggregate:'聚合',
 create:'创建集合',drop:'删除集合',renameCollection:'重命名集合',dropDatabase:'删除数据库',
 createIndexes:'创建索引',dropIndexes:'删除索引',createUser:'创建用户',dropUser:'删除用户',
 updateUser:'修改用户',createRole:'创建角色',dropRole:'删除角色',updateRole:'修改角色',
 'operation.review':'核对操作结果'
};
const operation=(value:string)=>Object.hasOwn(commands,value)?commands[value]:auditActionLabel(value);
const date=(value:unknown)=>typeof value==='number'?new Date(value*1000).toLocaleString('zh-CN',{hour12:false}):'—';
const target=(row:JsonObject)=>row.file_event?'文件 #'+String((row.file_event as JsonObject).file_id).slice(0,8):[row.database_name,row.collection_name].filter(Boolean).join('.')||'—';
function Disposition({record,show}:{record:JsonObject;show?:()=>void}){
 if(!record.transaction_id)return '—';
 const [label,color]=decisions[String(record.transaction_status)]??decisions.unknown;
 return <div><Tag color={color}>{label}</Tag>
   {show&&<Button type="link" size="small" style={{paddingInline:0,minWidth:0}} title="查看事务" onClick={show}>查看事务</Button>}
   {(show||!!record.reason)&&<div><Typography.Text type="secondary" style={{fontSize:12}}>
     {show&&<span title={String(record.transaction_id)}>{String(record.transaction_id).slice(0,8)} </span>}
     {Boolean(record.reason)&&(reasons[String(record.reason)]??String(record.reason))}
   </Typography.Text></div>}
 </div>;
}
function RecordedConnection({record,names}:{record:JsonObject;names:Map<string,string>}) {
 const id=String(record.connection_id??'');
 if(!id)return <>—</>;
 const label=record.connection_label as Label|undefined;
 const current=names.get(id);
 return <div style={{overflowWrap:'anywhere'}}>
   <Identity id={id} label={label?.name??(current?'编号 '+id.slice(0,8):id)}/>
   <div>{label?<><EnvironmentTag value={label.environment}/> {id.slice(0,8)}</>
     :<Typography.Text type="secondary">当时名称未记录</Typography.Text>}</div>
   {!current&&<Typography.Text type="secondary">连接已移除或不可见</Typography.Text>}
 </div>;
}
function TransactionDrawer({id,close,users,names}:{id:string;close:()=>void;users:Map<string,string>;names:Map<string,string>}){
 const query=useCursorPage<Page>('/audit?'+listQuery({transaction_id:id,timeline:'true'}));
 const row=query.data?.records[0];
 return <SideDrawer title="事务详情" width={680} open onClose={close} extra={<Button onClick={query.reload}>刷新事务</Button>}>
  <Space direction="vertical" style={{width:'100%'}} size="middle">
   <Identity id={id} label={'事务编号 '+id}/>
   {row&&<Space wrap>操作者 {resolveDisplayName(row.actor_id,users)}　连接 <RecordedConnection record={row} names={names}/>
    <Disposition record={row}/></Space>}
   {query.error&&<Alert type="error" message={query.error}/>}
   <Table<JsonObject> size="small" rowKey="id" pagination={false} loading={query.busy}
     dataSource={query.data?.records} scroll={{x:552}} expandable={{expandedRowRender:r=><JsonPreview label="技术详情" value={pretty(r)}/>}}
     columns={[
      {title:'时间',dataIndex:'created_at',render:date},
      {title:'执行过程',render:(_,r)=><>{operation(String(r.action))}<div>{target(r)}</div></>},
      {title:'影响文档数',dataIndex:'affected_count',render:v=>v??'—'},
      {title:'命令结果',dataIndex:'outcome',render:v=><StatusTag state={v}/>},
     ]}/>
   {query.controls}
  </Space>
 </SideDrawer>;
}

export default function Audit({connections,current,onRefreshConnections}:{connections:Connection[];current?:string;onRefreshConnections:()=>void}){
 const [draft,setDraft]=useState<Filters>({}),[time,setTime]=useState<Filters|null>({});
 const [filter,setFilter]=useState(''),[reset,setReset]=useState(0),[more,setMore]=useState(false);
 const [transaction,setTransaction]=useState('');
 const query=useCursorPage<Page>('/audit'+(filter?'?'+filter:''));
 const facets=useRemote<Page>('/audit?facets=true&limit=1'),members=useRemote<unknown>('/members');
 const options=facets.data?.facets;
 const users=useMemo(()=>new Map(listFrom<User>(members.data,'members').map(user=>[user.id,user.username])),[members.data]);
 const names=useMemo(()=>new Map(connections.map(c=>[c.id,c.name])),[connections]);
 const labels=useMemo(()=>{
   const values=new Map<string,Set<string>>();
   for(const item of [...connections,...options?.labels??[]]){
     const labels=values.get(item.id)??new Set<string>();
     labels.add('['+(item.environment?.name??'未标记')+'] '+item.name);
     values.set(item.id,labels);
   }
   return values;
 },[connections,options]);
 const reload=()=>{query.reload();facets.reload();members.reload();onRefreshConnections();};
 function apply(fields:Filters){
   setFilter(listQuery(fields));query.reload();
 }
 function pick(key:string,title:string,values:string[],label:(value:string)=>string,width=154){
   return <Select showSearch optionFilterProp="label" aria-label={title} placeholder={title} allowClear
     style={{width}} value={draft[key]} onChange={v=>setDraft({...draft,[key]:v})}
     options={values.map(value=>({value,label:label(value)}))}/>;
 }
 function field(key:string,title:string,width=145){
   return <Input aria-label={title} placeholder={title} allowClear style={{width}} value={draft[key]||''}
     onChange={e=>setDraft({...draft,[key]:e.target.value})}/>;
 }
 return <>
  <PageHeading refreshing={query.busy||members.refreshing} title="操作审计" extra={<Button icon={<ReloadOutlined/>} onClick={reload}>刷新</Button>}/>
  {query.error&&<Alert type="error" message={query.error}/>}
  {(members.error||facets.error)&&<Alert type="warning" message="部分筛选项未能加载，请刷新重试。"/>}
  <Card>
   <form onSubmit={e=>{e.preventDefault();if(time)apply({...draft,...time});}} style={{marginBottom:16}}>
    <Space wrap>
     <TimeFilter key={reset} onChange={setTime}/>
     {pick('actor_id','全部操作者',[...new Set([...users.keys(),...options?.actors??[]])],id=>users.get(id)??'成员未记录 · '+id)}
     {pick('connection_id','全部连接',[...new Set([...names.keys(),...options?.connections??[]])],id=>{
      const [name,...aliases]=labels.get(id)??[];
      return name?name+' · '+id.slice(0,8)+(!names.has(id)?'（已移除）':'')+
        (aliases.length?' · 曾用 '+aliases.join(' / '):''):'连接未记录 · '+id;
     },214)}
     <Button disabled={!current||!time} onClick={()=>{setDraft({...draft,connection_id:current});apply({...draft,...time,connection_id:current});}}>仅当前连接</Button>
     {pick('action','全部操作',options?.actions??[],a=>operation(a)+' · '+a,186)}
     {pick('outcome','全部结果',options?.outcomes??[],v=>statusPresentation(v).label,128)}
     <Button type="link" aria-expanded={more} onClick={()=>setMore(!more)}>{more?'收起筛选':'更多筛选'+(draft.database||draft.collection||draft.transaction_id||draft.transaction_status?'（已设置）':'')}</Button>
     {more&&<>{field('database','数据库')}{field('collection','集合')}
       {pick('transaction_status','全部事务状态',Object.keys(decisions),v=>decisions[v][0])}
       {field('transaction_id','完整事务编号',265)}</>}
     <Button onClick={()=>{setDraft({});setTime({});setReset(n=>n+1);apply({});}}>重置</Button>
     <Button type="primary" disabled={!time} htmlType="submit">查询</Button>
    </Space>
   </form>
   <Table<JsonObject> size="small" tableLayout="fixed" style={{overflowWrap:'anywhere'}} scroll={{x:976}} rowKey="id" loading={query.busy} dataSource={query.data?.records} pagination={false}
    locale={{emptyText:query.error?'审计记录加载失败':filter?'没有符合条件的记录':'暂无审计记录'}} columns={[
     {title:'时间',dataIndex:'created_at',width:116,render:date},
     {title:'操作者',width:108,render:(_,r)=>{const id=r.user_id??r.actor_id;return <Identity id={id} label={resolveDisplayName(id,users,r.username)}/>;}},
     {title:'操作',width:126,render:(_,r)=>{const action=String(r.action??r.operation),label=operation(action);return <div>{label}{label!==action&&<Typography.Text type="secondary" title={action} style={{display:'block',fontFamily:'monospace',fontSize:12,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{action}</Typography.Text>}</div>;}},
     {title:'连接',width:128,render:(_,r)=><RecordedConnection record={r} names={names}/>},
     {title:'数据库 / 集合',render:(_,r)=>target(r)},
     {title:'影响文档数',width:91,dataIndex:'affected_count',render:v=>v??'—'},
     {title:'操作状态',width:94,dataIndex:'outcome',render:value=><StatusTag state={value}/>},
     {title:'事务结果',width:151,render:(_,r)=><Disposition record={r} show={()=>setTransaction(String(r.transaction_id))}/>}
    ]} expandable={{columnWidth:40,expandedRowRender:r=><JsonPreview label="审计记录" value={pretty(r)}/>}}/>
   {query.controls}
  </Card>
  {transaction&&<TransactionDrawer id={transaction} close={()=>setTransaction('')} users={users} names={names}/>}
 </>;
}
