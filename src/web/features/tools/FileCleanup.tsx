import { Alert,Button,Space,Typography } from 'antd';
import {useEffect,useRef,useState} from 'react';
import type {CleanupPreview,CleanupResult,ManagedFile} from '../../../shared/managed-files';
import type {Connection} from '../../shared/types';
import {ApiError,connectionPath,errorText,post} from '../../shared/api/api';
import {useReview} from '../../shared/ui/TargetInput';
import {ConnectionTarget} from '../../shared/ui/ConnectionTarget';
import {usePageActivity} from '../../shared/workspace/activity';
import {bytes,fileTime,fileType,originLabel} from './filePresentation';

function ReviewList({items}:{items:ManagedFile[]}){
  const groups=new Map<string,number>();
  for(const item of items)groups.set(fileType(item),(groups.get(fileType(item))||0)+1);
  return <>
    <div>{[...groups].map(([type,n])=>type+' '+n+' 个').join('　')}</div>
    <ol style={{maxHeight:230,overflowY:'auto',overflowWrap:'anywhere',paddingLeft:24}}>
      {items.map(item=><li key={item.id} style={{marginBottom:8}}>
        <bdi>{item.name}</bdi> · #{item.id.slice(0,8)} · {bytes(item.size)}
        <div>{originLabel(item)} · {fileTime(item.generated_at)}</div>
        {item.unavailable&&<Typography.Text type="warning">{item.unavailable}</Typography.Text>}
      </li>)}
    </ol>
  </>;
}

export function useFileCleanup(connection:Connection,onChanged:()=>void) {
  const [busy,setBusy]=useState(false),pending=useRef(false);
  const [result,setResult]=useState<CleanupResult>(),[problem,setProblem]=useState('');
  const identity=connection.id+'/'+connection.updated_at;
  const ask=useReview(identity),activity=usePageActivity();
  const generation=useRef(0);
  useEffect(()=>()=>{generation.current++;},[identity]);
  async function start(file_ids:string[]) {
    if(pending.current||!file_ids.length)return;
    const revision=activity?.revision,stamp=generation.current;
    const valid=()=>generation.current===stamp&&(!activity||activity.active&&activity.alive&&activity.revision===revision);
    pending.current=true;setBusy(true);setResult(undefined);setProblem('');
    let sent=false;
    try {
      const path=connectionPath(connection.id)+'/files/cleanup';
      const {files,bytes:total,rule}=await post<CleanupPreview>(path+'-preview',{file_ids});
      if(!valid())return;
      if(!rule){
        setProblem(files.filter(f=>f.blocked).map(f=>f.name+' #'+f.id.slice(0,8)+' · '+f.blocked).join('　'));
        return;
      }
      const confirmation=await ask(rule,<Space direction="vertical" style={{width:'100%'}}>
        <ConnectionTarget connection={connection}/>
        <strong>已选 {files.length} 个文件 · {bytes(total)}</strong>
        <ReviewList items={files}/>
      </Space>,'我已核对所选文件，并确认不再需要这些文件。');
      if(!valid())return;
      sent=true;
      const response=await post<CleanupResult>(path,{file_ids,confirmation});
      if(valid())setResult(response);
    }catch(e){
      if(valid()&&errorText(e)!=='已取消')setProblem(sent&&(!(e instanceof ApiError)||e.status>=500)
        ?'清理结果待核对，请刷新文件列表并查看操作审计，勿重复提交。':errorText(e));
    }finally{
      pending.current=false;setBusy(false);if(sent)onChanged();
    }
  }
  const feedback=problem?<Alert closable showIcon type="warning" message={problem} onClose={()=>setProblem('')}/>:
    result&&<Alert closable showIcon onClose={()=>setResult(undefined)}
      type={result.failed.length?'warning':'success'}
      message={'已清理 '+result.deleted.length+' 个文件（'+bytes(result.bytes)+'），失败 '+result.failed.length+' 个，未处理 '+result.remaining.length+' 个'}
      description={result.failed.length?<div>
        {result.failed.map(item=><div key={item.id}>#{item.id}　{item.reason}</div>)}
        {result.remaining.length>0&&<details><summary>查看未处理文件编号</summary>{result.remaining.join('、')}</details>}
        <Button onClick={()=>void start(result.failed.map(x=>x.id).concat(result.remaining))} loading={busy}>重新核对剩余文件</Button>
      </div>:undefined}/>;
  return {start,busy,feedback};
}
