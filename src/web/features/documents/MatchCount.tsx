import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from 'antd';
import type { Doc, Target } from '../../../shared/document-query';
import { ApiError, connectionPath, post } from '../../shared/api/api';
import type { Connection, Execution } from '../../shared/types';
import { countCommand, matchedCount } from './countModel';

interface Props {
  connection:Connection;
  target:Target;
  revision:string;
  command:Doc;
  reason?:string;
  onChanged:()=>void;
  review?:boolean;
}
type Count = { value:bigint; time:Date } | { error:string } | 'pending';

export function MatchCount(props:Props) {
  const {connection,target,revision}=props;
  const key=JSON.stringify([connection.id,connection.runtime_revision,target.database,target.collection,revision]);
  return <CountControl key={key} {...props}/>;
}

function CountControl({connection,target,revision,command,reason,onChanged,review}:Props) {
  const request=useRef<AbortController>();
  const [status,setStatus]=useState<Count>();
  const aggregate=useMemo(()=>countCommand(target.collection,command),[target.collection,command]);
  function abort() {
    request.current?.abort();
    request.current=undefined;
  }
  useLayoutEffect(()=>{ setStatus(undefined); return abort; },[aggregate]);
  // A 403 triggers a background authorization check. Keep its explanation
  // when that check finishes instead of silently returning to “未统计”.
  useLayoutEffect(()=>{
    if (!reason) return;
    setStatus(previous=>previous && previous!=='pending' && 'value' in previous ? undefined : previous);
  },[reason]);
  const restriction=reason || (!aggregate ? '当前条件无法可靠统计，实际匹配数量未知。' : undefined);
  async function count() {
    if (request.current || restriction || !aggregate) return;
    const controller=new AbortController();
    request.current=controller;
    setStatus('pending');
    try {
      const response=await post<Execution>(connectionPath(connection.id)+'/execute',{
        database:target.database, command:aggregate, match_count:true,
        target_revision:revision,connection_revision:connection.runtime_revision,
      },controller.signal);
      if (request.current!==controller) return;
      const value=matchedCount(response);
      if (value===undefined) throw new Error();
      setStatus({value,time:new Date()});
    } catch (e) {
      if (request.current!==controller) return;
      if (e instanceof ApiError && ['TARGET_CHANGED','CONNECTION_CHANGED'].includes(e.code??'')) onChanged();
      setStatus({error:e instanceof ApiError && e.status===403 ?
        '缺少查询权限，无法统计。' : '统计未完成，实际匹配数量未知。'});
    } finally {
      if (request.current===controller) request.current=undefined;
    }
  }
  return <span className="dq-match-count" aria-live="polite">
    {restriction ? <span className="dq-count-warning">无法统计 · {restriction}</span>
      : status==='pending' ? <>正在统计<Button size="small" type="link" onClick={()=>{abort();setStatus(undefined);}}>取消统计</Button></>
      : <>
        {status && 'value' in status ? <>
          <strong>{review?'预计匹配':'全部匹配'} {status.value.toLocaleString()} 条</strong>
          <small title={status.time.toLocaleString()}>统计于 {status.time.toLocaleTimeString('zh-CN',{hour12:false})}</small>
        </> : status ? <span className="dq-count-warning">{status.error}</span> : review && '预计匹配 · 未统计'}
        <Button type="link" size="small" title="按筛选条件统计全部匹配，可能需要较长时间" onClick={count}>
          {status?'重新统计':'统计匹配数'}
        </Button>
      </>}
  </span>;
}
