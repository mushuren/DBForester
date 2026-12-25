import {useFileCleanup} from './FileCleanup';
import { Alert,App,Button,Descriptions,Input,Select,Space,Table,Tag,Typography } from 'antd';
import { SideDrawer } from '../../shared/ui/overlays';
import { useState } from 'react';
import { DownloadOutlined,ReloadOutlined } from '@ant-design/icons';
import { fileCategories,type ManagedFile } from '../../../shared/managed-files';
import { api,connectionPath,errorText,post } from '../../shared/api/api';
import type { Connection,Job } from '../../shared/types';
import { ConnectionTarget } from '../../shared/ui/ConnectionTarget';
import { connectionLabel } from '../../shared/ui/connectionLabel';
import { TimeFilter,useCursorPage,type CursorPage } from '../../shared/ui/PagedList';
import { listQuery,type Filters } from '../../shared/ui/listFilters';
import { ReadFailure } from '../../shared/ui/FailureAlert';
import { usePageActive } from '../../shared/workspace/activity';
import { bytes,fileTime,fileType,originLabel,originNotice } from './filePresentation';
import { StatusTag } from '../../shared/ui/StatusTag';

interface Stats {count:number;bytes:number}
export interface FilePage extends CursorPage {files:ManagedFile[];total:Stats;filtered:Stats;can_delete:boolean;candidates?:{in_use:number;selectable:number}}
export const categories=Object.entries(fileCategories).map(([value,label])=>({value,label}));
export const fileUrl=(cid:string,id:string)=>connectionPath(cid)+'/files/'+encodeURIComponent(id);

export function FileIdentity({file}:{file:ManagedFile}){
  return <div style={{overflowWrap:'anywhere'}}>
    <bdi>{file.name}</bdi> · <code>#{file.id.slice(0,8)}</code>
    <div>{originLabel(file)} · {fileTime(file.generated_at)}</div>
    {file.origin?.target_address&&<Typography.Text type="secondary">{file.origin.target_address}</Typography.Text>}
  </div>;
}

function Download({cid,file}:{cid:string;file:ManagedFile}){
  return <Button icon={<DownloadOutlined/>} size="small" disabled={!!file.unavailable}
    href={file.unavailable?undefined:'/api'+fileUrl(cid,file.id)} download>下载</Button>;
}

interface Props {connection:Connection;connections:Connection[];openJob:(id:string)=>void}
export function FilesPanel({connection,connections,openJob}:Props){
  const {message}=App.useApp(),active=usePageActive();
  const [draft,setDraft]=useState<Filters>({}),[time,setTime]=useState<Filters|null>({}),[reset,setReset]=useState(0);
  const [filter,setFilter]=useState('');
  const [cleaning,setCleaning]=useState(false),[ids,setIds]=useState<string[]>([]);
  const [age,setAge]=useState(90),[types,setTypes]=useState<string[]>(['log','export']);
  const [selected,setSelected]=useState<string>();
  const [destination,setDestination]=useState<string>(),[copying,setCopying]=useState(false);
  const [sourceJob,setSourceJob]=useState<Job>();
  const base=connectionPath(connection.id)+'/files';
  const params=cleaning?'candidates=true&'+filter:filter;
  const query=useCursorPage<FilePage>(base+(params?'?'+params:''));
  const {total,filtered,files,can_delete,candidates}=query.data??{};
  const cleanup=useFileCleanup(connection,()=>{setIds([]);choose();query.reload();});
  const file=files?.find(f=>f.id===selected);
  const origin=file?.origin,notice=file&&originNotice(file,connection);
  const targets=connections.filter(c=>c.role==='admin'&&c.id!==connection.id);
  const dest=targets.find(c=>c.id===destination);
  function choose(id?:string){setSelected(id);setDestination(undefined);setSourceJob(undefined);}
  function apply(values:Filters){setIds([]);choose();setFilter(listQuery(values));query.reload();}
  async function copy(){
    if(!file||!dest||copying)return;
    setCopying(true);
    try {
      await post(connectionPath(dest.id)+'/files/copy',{source_connection_id:connection.id,file_id:file.id});
      message.success('文件已复制到 '+connectionLabel(dest));setDestination(undefined);
    } catch(e){message.error(errorText(e));}
    finally{setCopying(false);}
  }
  async function inspect(){
    if(!origin?.job_id)return;
    if(origin.connection_id===connection.id){choose();openJob(origin.job_id);return;}
    try{
      const result=await api<{job:Job}>(connectionPath(origin.connection_id)+'/jobs/'+encodeURIComponent(origin.job_id));
      setSourceJob(result.job);
    }catch(e){message.error(errorText(e));}
  }
  return <>
    <div style={{display:'flex',gap:16,alignItems:'center',flexWrap:'wrap',marginBottom:14}}>
      <ConnectionTarget connection={connection}/>
      {total&&<Typography.Text>共 <strong>{total.count}</strong> 个文件　占用 <strong>{bytes(total.bytes)}</strong></Typography.Text>}
      <Button icon={<ReloadOutlined/>} onClick={()=>{setIds([]);query.reload();}}>刷新文件</Button>
      {(can_delete||cleaning)&&<Button disabled={cleanup.busy} onClick={()=>{
        setCleaning(!cleaning);setDraft({});setTime({});setReset(n=>n+1);
        apply(cleaning?{}:{category:types.join(',')||'none',to:String(Date.now()/1000-age*86400)});
      }}>{cleaning?'返回文件列表':'筛选清理候选'}</Button>}
    </div>
    {cleanup.feedback}
    {cleaning?<Space wrap style={{marginBlock:12}}>
      <Select mode="multiple" aria-label="清理文件类型" placeholder="文件类型" style={{minWidth:230}} options={categories} value={types}
        onChange={v=>{setTypes(v);apply({category:v.join(',')||'none',to:String(Date.now()/1000-age*86400)});}}/>
      <Select aria-label="保存时间" value={age} style={{width:158}}
        options={[0,7,30,90,180,365].map(value=>({value,label:value?'保存超过 '+value+' 天':'全部保存时间'}))}
        onChange={v=>{setAge(v);apply({category:types.join(',')||'none',to:String(Date.now()/1000-v*86400)});}}/>
      {filtered&&<span>匹配 {filtered.count} 个 · {bytes(filtered.bytes)}</span>}
      {candidates&&<span>可选 {candidates.selectable} 个 · 使用中 {candidates.in_use} 个</span>}
      <Button danger disabled={!can_delete||query.busy||!ids.length||ids.length>500} loading={cleanup.busy}
        onClick={()=>void cleanup.start(ids)}>核对删除（{ids.length}）</Button>
      {ids.length>500&&<Typography.Text type="warning">一次最多核对 500 个文件，请减少选择。</Typography.Text>}
    </Space>:<form onSubmit={e=>{e.preventDefault();if(time)apply({...draft,...time});}} style={{marginBottom:12}}>
      <Space wrap>
        <Select aria-label="文件类型" placeholder="全部类型" style={{width:132}} allowClear options={categories} value={draft.category} onChange={v=>setDraft({...draft,category:v})}/>
        <TimeFilter key={reset} onChange={setTime}/>
        <Input aria-label="文件名称或编号" allowClear placeholder="文件名称或编号" style={{width:184}} value={draft.search??''} onChange={e=>setDraft({...draft,search:e.target.value})}/>
        <Input aria-label="关联任务编号" allowClear placeholder="关联任务编号" style={{width:155}} value={draft.job_id??''} onChange={e=>setDraft({...draft,job_id:e.target.value})}/>
        <Button onClick={()=>{setDraft({});setTime({});setReset(v=>v+1);apply({});}}>重置</Button>
        <Button type="primary" htmlType="submit" disabled={!time}>查询</Button>
        {filter&&filtered&&<span>匹配 {filtered.count} 个 · {bytes(filtered.bytes)}</span>}
      </Space>
    </form>}
    <ReadFailure query={query} title="文件列表加载失败"/>
    <Table<ManagedFile> rowSelection={cleaning&&can_delete?{
      selectedRowKeys:ids,preserveSelectedRowKeys:true,onChange:keys=>setIds(keys.map(String)),
      getCheckboxProps:file=>({disabled:!!file.blocked||cleanup.busy,title:file.blocked,'aria-label':'选择文件 '+file.name+' '+file.id.slice(0,8)})
    }:undefined} pagination={false} rowKey="id" size="small" dataSource={files} loading={query.busy}
      scroll={{x:948}} locale={{emptyText:query.error?'文件读取失败':filter?'没有符合条件的文件':'当前连接暂无受管文件'}}
      columns={[
        {title:'文件名称',width:232,render:(_,r)=><><Button type="link" style={{padding:0,minWidth:0,maxWidth:'100%',whiteSpace:'normal',height:'auto',textAlign:'left',overflowWrap:'anywhere'}} onClick={()=>choose(r.id)}>{r.name}</Button><div><Typography.Text type="secondary">#{r.id.slice(0,8)}</Typography.Text></div></>},
        {title:'来源',render:(_,r)=><>{originLabel(r)}{r.origin?.source_id&&r.origin.source_id!==connection.source_id&&<div><Tag color="orange">其他来源</Tag></div>}</>},
        {title:'类型',width:134,render:(_,r)=>fileType(r)},
        {title:'大小',width:112,render:(_,r)=><span title={r.size+' 字节'}>{bytes(r.size)}</span>},
        {title:'保存时间',width:156,render:(_,r)=>fileTime(r.created_at)},
        {title:'状态',width:124,render:(_,r)=>r.unavailable?<Tag color="error">不可用</Tag>:r.blocked?<Tag color="orange" title={r.blocked}>使用中</Tag>:<Tag color="green">可用</Tag>},
        {title:'操作',width:100,render:(_,r)=><Download cid={connection.id} file={r}/>},
      ]}/>
    {query.controls}
    {file&&<SideDrawer title="文件详情" width={555} open={active} onClose={()=>choose()}>
      <Space direction="vertical" size="middle" style={{width:'100%'}}>
        <FileIdentity file={file}/>
        {(file.unavailable||file.blocked||notice)&&<Alert type="warning" showIcon message={[file.unavailable,file.blocked,notice].filter(Boolean).join('　')}/>}
        <Descriptions bordered size="small" column={1} items={[
          {key:'id',label:'文件编号',children:<Typography.Text copyable>{file.id}</Typography.Text>},
          {key:'type',label:'文件类型',children:fileType(file)},
          {key:'bytes',label:'文件大小',children:bytes(file.size)+'（'+file.size+' 字节）'},
          {key:'time',label:file.kind==='copy'?'复制时间':'保存时间',children:fileTime(file.created_at)},
          {key:'actor',label:file.kind==='copy'?'复制成员':'创建成员',children:file.creator||'未记录'},
          {key:'tool',label:'生成工具',children:origin?.tool||'未记录'},
          {key:'scope',label:'数据范围',children:[origin?.database,origin?.collection].filter(Boolean).join('.')||(file.purpose==='backup'&&origin?.tool?'完整部署':'未记录')},
          {key:'source',label:'关联任务',children:origin?.job_id?<Button size="small" type="link" onClick={inspect}>查看任务 · {origin.job_id.slice(0,8)}</Button>:'未记录或不可见'},
        ]}/>
        {sourceJob&&sourceJob.id===origin?.job_id&&<Space wrap>{sourceJob.id} {sourceJob.tool} <StatusTag state={sourceJob.state}/></Space>}
        <Space wrap><Download cid={connection.id} file={file}/>
          {can_delete&&<Button size="small" danger disabled={!!file.blocked} loading={cleanup.busy}
            onClick={()=>{choose();void cleanup.start([file.id]);}}>永久删除</Button>}
        </Space>
        {targets.length>0&&<Space wrap>
          <Select aria-label="目标连接" placeholder="目标连接" style={{width:240}} value={dest?.id} onChange={setDestination}
            options={targets.map(c=>({value:c.id,label:connectionLabel(c)}))}/>
          <Button onClick={copy} disabled={!dest||!!file.unavailable} loading={copying}>复制到其他连接</Button>
        </Space>}
      </Space>
    </SideDrawer>}
  </>;
}
