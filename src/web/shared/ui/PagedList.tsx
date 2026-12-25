import { Alert, Button, Input, Select, Space } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { api, errorText } from '../api/api';
import { usePageActive } from '../workspace/activity';
import { listQuery, nextPositions, timeFilter } from './listFilters';

export interface CursorPage { next_cursor?:string|null; first_cursor?:string }
export function useCursorPage<T extends CursorPage>(path:string|null, initialSize=20) {
  const active=usePageActive();
  const [size,setSize]=useState(initialSize);
  const [revision,setRevision]=useState(0);
  const [stack,setStack]=useState({path, positions:['']});
  const positions=stack.path===path?stack.positions:[''];
  const url=path && path+(path.includes('?')?'&':'?')+listQuery({paged:'true',limit:String(size),cursor:positions.at(-1)});
  const [response,setResponse]=useState<{url:string; data?:T; error?:string}>();
  const [pending,setPending]=useState(false);
  // Keep only this page and the previous cursor positions, never a history of payloads.
  useEffect(()=>{
    if(!active||!url) return;
    const controller=new AbortController(), {signal}=controller;
    setPending(true);
    void api<T>(url,{signal}).then(data=>{
      if(!signal.aborted) setResponse({url,data});
    }).catch(error=>{
      if(!signal.aborted) setResponse({url,error:errorText(error)});
    }).finally(()=>{if(!signal.aborted)setPending(false);});
    return ()=>controller.abort();
  },[url,revision,active]);
  const current=response?.url===url?response:undefined, data=current?.data;
  const busy=!!url&&active&&(!current||pending);
  const reload=useCallback(()=>{setStack({path,positions:['']});setRevision(n=>n+1);},[path]);
  const refreshPage=useCallback(()=>setRevision(n=>n+1),[]);
  const controls=<div style={{display:'flex',justifyContent:'flex-end',marginTop:14}}>
    <Space wrap>
      <Select aria-label="每页条数" value={size} disabled={busy}
        options={[20,50,100].map(value=>({value,label:'每页 '+value+' 条'}))}
        onChange={value=>{setSize(value);reload();}}/>
      第 {positions.length} 页
      <Button disabled={busy||positions.length<2} onClick={()=>setStack({path,positions:positions.slice(0,-1)})}>上一页</Button>
      <Button disabled={busy||!data?.next_cursor} onClick={()=>{
        if(data?.next_cursor)setStack({path,positions:nextPositions(positions,data.first_cursor,data.next_cursor)});
      }}>下一页</Button>
    </Space>
  </div>;
  return {data, error:current?.error??'', busy, controls, reload, refreshPage};
}

export function TimeFilter({onChange}:{onChange:(value:ReturnType<typeof timeFilter>|null)=>void}) {
  const [preset,setPreset]=useState(''),[from,setFrom]=useState(''),[to,setTo]=useState(''),[error,setError]=useState('');
  function update(name:string,start:string,end:string) {
    try{onChange(timeFilter(name,start,end));setError('');}
    catch(e){onChange(null);setError((e as Error).message);}
  }
  return <Space wrap>
    <Select aria-label="时间范围" style={{width:128}} value={preset} options={[
      {value:'',label:'全部时间'},{value:'1',label:'今天'},{value:'7',label:'最近 7 天'},
      {value:'30',label:'最近 30 天'},{value:'custom',label:'自定义时间'}]}
      onChange={v=>{setPreset(v);update(v,from,to);}}/>
    {preset==='custom'&&<>
      <Input type="datetime-local" aria-label="开始时间" value={from} onChange={e=>{setFrom(e.target.value);update(preset,e.target.value,to);}}/>
      至
      <Input type="datetime-local" aria-label="结束时间（不含）" value={to} onChange={e=>{setTo(e.target.value);update(preset,from,e.target.value);}}/>
      {error&&<Alert type="warning" message={error}/>}
    </>}
  </Space>;
}
