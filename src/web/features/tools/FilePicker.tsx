import { useEffect, useState } from 'react';
import { Alert, Button, Input, Select, Space, Table } from 'antd';
import { AppModal } from '../../shared/ui/overlays';
import type { ManagedFile } from '../../../shared/managed-files';
import { connectionPath, api } from '../../shared/api/api';
import type { Connection } from '../../shared/types';
import { listQuery, type Filters } from '../../shared/ui/listFilters';
import { TimeFilter,useCursorPage } from '../../shared/ui/PagedList';
import { usePageActive } from '../../shared/workspace/activity';
import { FileIdentity,fileUrl,type FilePage } from './FilesPanel';
import { bytes,fileLabel,fileType,originNotice,referencedIds,verifyPair } from './filePresentation';

export async function reviewFiles(cid:string,input:string,options:Record<string,unknown>,sharded:boolean) {
  const ids=referencedIds(input,options);
  const files=await Promise.all(ids.map(async id=>{
    if(!/^[a-f0-9-]{36}$/.test(id))throw new Error('输入文件编号无效，请重新选择。');
    const {file}=await api<{file:ManagedFile}>(fileUrl(cid,id)+'/metadata');
    if(file.unavailable||file.id!==id)throw new Error(file.unavailable||'请重新核对输入文件。');
    return file;
  }));
  if(sharded)verifyPair(files.find(f=>f.id===input),files.find(f=>f.id===options.manifest_file_id));
  return files;
}
export function FileReview({files,connection}:{files:ManagedFile[];connection:Connection}){
  return <>{files.map(file=><div key={file.id}>
    <strong>{fileType(file)} · {bytes(file.size)}</strong>
    <FileIdentity file={file}/>
    {originNotice(file,connection)&&<Alert type="warning" showIcon message={originNotice(file,connection)}/>}
  </div>)}</>;
}

interface Props {
  cid:string; value?:string; placeholder:string; onChange:(file?:ManagedFile)=>void;
  revision:number; className?:string;
}
export function FilePicker({cid,value,placeholder,onChange,revision,className}:Props){
  const [search,setSearch]=useState(''),[text,setText]=useState(''),[open,setOpen]=useState(false);
  const [detail,setDetail]=useState(false),[time,setTime]=useState<Filters|null>({}),[job,setJob]=useState('');
  const [chosen,setChosen]=useState<ManagedFile>();
  const active=usePageActive();
  useEffect(()=>{const timer=setTimeout(()=>setSearch(text),230);return ()=>clearTimeout(timer);},[text]);
  const params=listQuery({search,...(detail?{...time,job_id:job}:{})});
  const list=useCursorPage<FilePage>((open||detail)&&cid&&time?connectionPath(cid)+'/files'+(params?'?'+params:''):null);
  const {refreshPage}=list;
  useEffect(()=>{if(revision)refreshPage();},[revision,refreshPage]);
  const files=list.data?.files||[];
  const options=files.map(file=>({value:file.id,label:fileLabel(file),file,disabled:!!file.unavailable}));
  function select(file?:ManagedFile) {
    onChange(file);setChosen(file);setDetail(false);setOpen(false);setText('');setSearch('');
  }
  return <div className={className} style={{display:'flex',minWidth:0,gap:6}}>
    <Select aria-label={placeholder} disabled={!cid} placeholder={placeholder} style={{minWidth:0,flex:1}} open={active&&open}
      onDropdownVisibleChange={v=>{setOpen(v);if(!v)setText('');}} showSearch allowClear filterOption={false}
      onSearch={setText} loading={list.busy} value={value||undefined} options={options}
      virtual={false} popupMatchSelectWidth={false} dropdownStyle={{maxWidth:'min(620px, 90vw)'}}
      labelRender={v=>chosen&&chosen.id===value?fileLabel(chosen):v.label||value}
      optionRender={({data})=><><FileIdentity file={data.file}/>{fileType(data.file)} · {bytes(data.file.size)} {data.file.unavailable}</>}
      notFoundContent={list.busy?'正在加载…':list.error||'没有匹配的文件'}
      onChange={id=>select(files.find(f=>f.id===id))}/>
    <Button disabled={!cid} onClick={()=>{setDetail(true);setText('');setSearch('');setTime({});setJob('');}}>查找文件</Button>
    {detail&&<AppModal open={active} title={placeholder} footer={null} width={810} onCancel={()=>{setDetail(false);setTime({});setText('');}}>
      <Space wrap style={{marginBottom:12}}>
        <Input aria-label="搜索文件" placeholder="文件名称或编号" value={text} onChange={e=>setText(e.target.value)}/>
        <Input aria-label="搜索关联任务" placeholder="关联任务编号" value={job} onChange={e=>setJob(e.target.value)}/>
        <TimeFilter onChange={setTime}/>
      </Space>
      {list.error&&<Alert type="error" message={list.error}/>}
      <Table<ManagedFile> rowKey="id" size="small" pagination={false} scroll={{y:355}} dataSource={files} loading={list.busy}
        columns={[
          {title:'文件及来源',render:(_,r)=><FileIdentity file={r}/>},
          {title:'类型',width:136,render:(_,r)=>fileType(r)},
          {title:'大小',width:108,render:(_,r)=>bytes(r.size)},
          {title:'操作',width:116,render:(_,r)=>r.unavailable||<Button size="small" onClick={()=>select(r)}>选择</Button>},
        ]}/>
      {list.controls}
    </AppModal>}
  </div>;
}
