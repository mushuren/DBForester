import { ConnectionTarget } from '../../shared/ui/ConnectionTarget';
import { ReadFailure, FailureAlert } from '../../shared/ui/FailureAlert';
import { useFailure } from '../../shared/workspace/useFailure';
import { blocked } from '../../../shared/permissions';
import { gridRules } from '../../../shared/tool-permissions';
import { AccessButton, AccessHint } from '../../shared/ui/AccessButton';
import { usePermissions } from '../../shared/workspace/usePermissions';
import { gridPage, type GridBatch } from './gridPage';
import { gridTarget } from './gridTarget';
import { usePageActive } from '../../shared/workspace/activity';
import { fileReview } from '../../../shared/confirmation';
import { useReview } from '../../shared/ui/TargetInput';
import { useEffect, useRef, useState } from 'react';
import { Alert, App, Button, Card, Input, Space, Table, Typography, Upload } from 'antd';
import { UploadOutlined } from '@ant-design/icons';
import { fileOperation, connectionPath, errorText, listFrom, pretty } from '../../shared/api/api';
import { JsonPreview, JsonSnippet, JsonText, PageHeading, PermissionNote } from '../../shared/ui/components';
import { useRemote } from '../../shared/workspace/useRemote';
import { formatDateValue,formatFileSize } from '../../shared/ui/presentation';
import type { Workspace, JsonObject } from '../../shared/types';
export default function GridFS({connection,database}:Workspace){
 const {message}=App.useApp();
 const active=usePageActive();
 const [bucket,setBucket]=useState('fs'), [activeBucket,setActiveBucket]=useState('fs');
 const [error,setError,feedback]=useFailure(), [offset,setOffset]=useState(0);
 const [transferring,setTransferring]=useState(false);
 const query='?database='+encodeURIComponent(database)+'&bucket='+encodeURIComponent(activeBucket);
 const base=connectionPath(connection.id)+'/gridfs';
 const rules=gridRules(database,activeBucket);
 const access=usePermissions(connection,database,activeBucket+'.files','',[{database,collection:activeBucket+'.chunks'}]);
 const listReason=blocked(access.check(rules.list)),download=access.check(rules.download);
 const remote=useRemote<GridBatch<JsonObject>>(listReason?null:base+query+'&offset='+offset);
 const rows=listFrom<JsonObject>(remote.data,'files');
 const target=gridTarget(bucket,activeBucket,remote);
 const empty=target.loaded&&offset===0&&rows.length===0;
 const upload=access.check(empty?gridRules(database,activeBucket,true).upload:rules.upload),remove=access.check(rules.remove);
 const page=gridPage(offset,remote.data,active && target.loaded);
 useEffect(()=>{
  if (page.offset!==offset) setOffset(page.offset);
 },[offset,page.offset]);
 const identity=JSON.stringify([connection.id,connection.runtime_revision??connection.updated_at,database,activeBucket,offset]);
 const canWrite=active && target.writable && connection.role!=='reader' && !connection.read_only;
 const writableTarget=useRef<string>();
 writableTarget.current=canWrite ? identity : undefined;
 const allowed=useRef({upload:false,remove:false});
 allowed.current={upload:canWrite&&!blocked(upload),remove:canWrite&&!blocked(remove)};
 function load(){
  if (!bucket.trim() || transferring || (!target.changed&&listReason)) return;
  setError('');
  if(bucket===activeBucket && offset===0) remote.reload();
  else {setActiveBucket(bucket);setOffset(0);}
 }
 function idPath(row:JsonObject){return base+'/'+encodeURIComponent(JSON.stringify(row._id??row.id))+query;}
 const ask=useReview(JSON.stringify([identity,bucket,canWrite,connection.updated_at]));
 const pending=useRef(false);
 async function transfer(file?:File,row?:JsonObject){
  const kind=file?'upload':'remove';
  if (pending.current || writableTarget.current!==identity || !allowed.current[kind]) return;
  pending.current=true;
  setTransferring(true);
  const filename=file?.name ?? String(row?.filename ?? ''), id=row?._id ?? row?.id;
  try {
   const rule=fileReview(connection,database,activeBucket,filename,id);
   const confirmation=await ask(rule,<Space direction="vertical">
     <ConnectionTarget connection={connection} resource={database+' / '+activeBucket}/>
     <Typography.Text strong>{filename}</Typography.Text>
     {row && <><Typography.Text code><JsonText value={JSON.stringify(id)}/></Typography.Text><span>删除后将无法恢复此文件。</span></>}
   </Space>);
   if (writableTarget.current!==identity || !allowed.current[kind]) return;
   if(file && confirmation){
     const body=new FormData(); body.append('file',file);
     await fileOperation(base+query,{method:'POST',body,headers:{'X-Confirmation-Kind':confirmation.kind,'X-Confirmation-Target':confirmation.target}});
     message.success('上传成功');
   }else if(row) await fileOperation(idPath(row),{method:'DELETE',body:JSON.stringify({confirmation})});
   setError(''); remote.reload();
  }catch(e){if(errorText(e)!=='已取消')setError(e);}
  finally{pending.current=false;setTransferring(false);}
 }
 return <>
 <PageHeading refreshing={remote.refreshing} title="GridFS 文件"/>
 <PermissionNote connection={connection}/>
 <div className="control-row section-actions">
  <Input addonBefore="Bucket" aria-label="Bucket" value={bucket} disabled={transferring}
    onChange={e=>{setBucket(e.target.value);setError('');}} className="control-input"/>
  <AccessButton reason={target.changed?undefined:listReason} disabled={!bucket.trim()||transferring} onClick={load}>加载文件</AccessButton>
  <AccessHint reason={blocked(upload)} label="上传文件"><Upload disabled={!canWrite||!!blocked(upload)||transferring} showUploadList={false} beforeUpload={file=>{void transfer(file);return false;}}>
   <Button type="primary" icon={<UploadOutlined/>} disabled={!canWrite||!!blocked(upload)||transferring}>上传文件</Button>
  </Upload></AccessHint>
  {target.loaded&&<Typography.Text>当前目标　<bdi>{database}</bdi> / <bdi>{activeBucket}</bdi></Typography.Text>}
 </div>
 {listReason&&!target.changed&&<Alert type="info" showIcon message={listReason}/>}
 {target.changed&&<Alert type="warning" showIcon message="Bucket 已变更，请先加载文件，再上传或删除。"/>}
 {error&&<FailureAlert title="文件操作未完成" error={error} feedback={feedback}/>}
 <ReadFailure query={remote} title="文件列表加载失败"/><Card><Table key={identity} rowKey={r=>JSON.stringify(r._id||r.id)} dataSource={rows} expandable={{expandedRowRender:row=><JsonPreview label="文件原始信息" value={pretty(row)}/>}} loading={remote.loading} pagination={{pageSize:20}} columns={[{title:'文件名',dataIndex:'filename'},{title:'大小',dataIndex:'length',render:v=>{const size=formatFileSize(v);return <Typography.Text title={size.exact}>{size.text}</Typography.Text>;}},{title:'上传时间',dataIndex:'uploadDate',render:v=>formatDateValue(v)},{title:'元数据',dataIndex:'metadata',render:v=><JsonSnippet label="文件元数据" value={JSON.stringify(v||{})}/>},{title:'操作',render:(_,row)=><Space>{blocked(download)?<AccessButton type="link" decision={download}>下载</AccessButton>:<a href={'/api'+idPath(row)} download>下载</a>}<AccessButton decision={remove} danger disabled={!canWrite||transferring} onClick={()=>void transfer(undefined,row)}>删除</AccessButton></Space>}]} /></Card>
 <Space className="section-actions">
  <Button disabled={transferring || target.changed || page.previous===undefined} onClick={()=>setOffset(page.previous??offset)}>上一批</Button>
  <Typography.Text>{!target.loaded || page.offset!==offset ? listReason?'未加载':remote.error?'加载失败':'正在加载' :
    rows.length?'第 '+(offset+1)+' 至 '+(offset+rows.length)+' 条':'本批无文件'}</Typography.Text>
  <Button disabled={transferring || target.changed || page.next===undefined} onClick={()=>setOffset(page.next??offset)}>下一批</Button>
 </Space></>;
}
