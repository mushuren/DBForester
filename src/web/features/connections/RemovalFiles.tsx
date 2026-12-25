import {Alert,Table,Typography} from 'antd';
import type {ManagedFile,RemovalInventory} from '../../../shared/managed-files';
import {fileCategories} from '../../../shared/managed-files';
import {connectionPath} from '../../shared/api/api';
import {useCursorPage} from '../../shared/ui/PagedList';
import {bytes,fileType,fileTime,originLabel} from '../tools/filePresentation';
import {useState} from 'react';

export function RemovalFiles({cid,inventory}:{cid:string;inventory:RemovalInventory}){
 const [open,setOpen]=useState(false);
 const page=useCursorPage<{files:ManagedFile[];next_cursor?:string;first_cursor?:string}>(open?connectionPath(cid)+'/files':null);
 return <div>
  <Typography.Title level={5} style={{margin:0}}>同时永久删除 {inventory.count} 个受管文件 · {bytes(inventory.bytes)}</Typography.Title>
  {inventory.groups.map(g=><div key={g.category}>{fileCategories[g.category]}　{g.count} 个　{bytes(g.bytes)}</div>)}
  <details onToggle={e=>setOpen(e.currentTarget.open)}>
   <summary style={{color:'#086653',cursor:'pointer',marginBlock:8}}>查看全部文件</summary>
   {page.error&&<Alert type="warning" message={page.error}/>}
   <Table<ManagedFile> size="small" rowKey="id" loading={page.busy} pagination={false} scroll={{y:190}}
     dataSource={page.data?.files} columns={[
       {title:'文件与来源',render:(_,file)=><div style={{overflowWrap:'anywhere'}}>{file.name} · #{file.id.slice(0,8)}
        <div>{originLabel(file)}</div><div>{fileTime(file.created_at)}</div>{file.blocked||file.unavailable}</div>},
       {title:'类型',width:148,render:(_,file)=>fileType(file)},
       {title:'占用',width:94,render:(_,file)=>bytes(file.size)},
     ]}/>
   {page.controls}
  </details>
 </div>;
}
