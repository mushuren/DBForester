import { useEffect, useRef, useState } from 'react';
import type { Target } from '../../../shared/document-query';
import { api, ApiError, connectionPath, errorText } from '../../shared/api/api';
import { reads } from '../../shared/api/queries';
import { invalidateIndexes } from '../../shared/api/indexListings';
import { useDraftState } from '../../shared/workspace/draftState';

interface Binding { key: string; revision: string }
const changed = '数据库或集合已变更，旧标签已停止写入。请核对目标后新建查询，已编辑的内容仍可复制。';

/** Keep the original revision with the tab across workspace unmounts. An old
 * tab never adopts a new revision on refresh, even if its name exists again. */
export function useDocumentTarget(cid:string, target:Target, active:boolean, closeCursor:()=>void, selection?:object) {
  const {database,collection}=target;
  const key=JSON.stringify([cid,database,collection]);
  const [binding,setBinding]=useDraftState<Binding | undefined>('target-revision',undefined,{dirty:false});
  const [problem,setProblem]=useState<{key:string;stale:boolean;message:string}>();
  const [retry,setRetry]=useState(0);
  const current=useRef(binding), close=useRef(closeCursor);
  close.current=closeCursor;
  const issue=problem?.key===key ? problem : undefined;
  const revision=binding?.key===key && !issue ? binding.revision : undefined;

  function invalidate() {
    setProblem({key,stale:true,message:changed});
    close.current();
    const root=connectionPath(cid)+'/databases';
    const list=root+'/'+encodeURIComponent(database)+'/collections';
    reads.invalidate(path=>path===root||path===list||path.startsWith(list+'?'),true,true);
    invalidateIndexes(cid,database,collection);
  }
  useEffect(()=>{
    if (!collection || !database || issue?.stale) return;
    let sequence=0;
    async function check() {
      const previous=current.current?.key===key ? current.current.revision : undefined;
      if (!previous && !active) return;
      const token=++sequence;
      const params=new URLSearchParams({database,collection});
      if (previous) params.set('revision',previous);
      try {
        const response=await api<{revision:string}>(connectionPath(cid)+'/document-target?'+params);
        if (token!==sequence) return;
        if (previous && response.revision!==previous) { invalidate(); return; }
        if (!previous) {
          current.current={key,revision:response.revision};
          setBinding(current.current);
        }
        setProblem(undefined);
      } catch (e) {
        if (token!==sequence) return;
        if (e instanceof ApiError && e.code==='TARGET_CHANGED') invalidate();
        else setProblem({key,stale:false,message:'暂时无法核对集合，写入已暂停。'+errorText(e)});
      }
    }
    const notify=(event:Event)=>{if ((event as CustomEvent).detail===cid) void check();};
    const focused=()=>{if(active && document.visibilityState==='visible') void check();};
    if (active) void check();
    window.addEventListener('document-targets-changed',notify);
    window.addEventListener('focus',focused);
    document.addEventListener('visibilitychange',focused);
    return ()=>{
      sequence++;
      window.removeEventListener('document-targets-changed',notify);
      window.removeEventListener('focus',focused);
      document.removeEventListener('visibilitychange',focused);
    };
  },[key,active,retry,issue?.stale,selection]);
  return {revision,issue,retry:()=>setRetry(n=>n+1),invalidate};
}
