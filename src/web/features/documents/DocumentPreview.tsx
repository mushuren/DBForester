import { Button, Checkbox, Space, Spin } from 'antd';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { blocked, type Decision } from '../../../shared/permissions';
import { previewCommand } from '../../../shared/preview';
import type { Doc, Query, Target } from '../../../shared/document-query';
import { ApiError, connectionPath, errorText, post, rowsFrom } from '../../shared/api/api';
import { feedbackFor } from '../../shared/api/feedback';
import { FailureAlert } from '../../shared/ui/FailureAlert';
import type { Connection, Execution } from '../../shared/types';
import { useWorkbenchPreferences } from './WorkbenchPreferences';
import { appendBatch, emptyWindow, type Snapshot } from './resultModel';
import { autoPreviewDecision } from './previewModel';

interface Options {
  connection:Connection; target:Target; type?:string; permission:Decision; active:boolean;
  idle:boolean; requested:boolean; revision?:string; invalid:boolean;
  onChanged:()=>void; learn:(q:Query, rows:Doc[])=>void; run:()=>void;
}

export function useDocumentPreview({connection,target,type,permission,active,idle,requested,revision,invalid,onChanged,learn,run}:Options) {
  const {loaded, value, save, savingPreview} = useWorkbenchPreferences();
  const [sample, setSample] = useState<Snapshot>();
  const [failure, setFailure] = useState<unknown>();
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController>();
  const key = JSON.stringify([connection.id,connection.runtime_revision,target.database,target.collection]);
  const consumed = useRef<string>();
  const denied = permission.state === 'denied' || permission.state === 'unsupported';
  function clear() {
    request.current?.abort();
    request.current = undefined;
    setPending(false);
    setFailure(undefined);
    setSample(undefined);
  }
  useLayoutEffect(() => {
    if (invalid || denied) clear();
    else if (!active && request.current) clear();
    return () => request.current?.abort();
  }, [key,active,invalid,denied]);
  useLayoutEffect(() => {clear();}, [key]);
  useEffect(() => {
    if (!idle && request.current) clear();
  }, [idle]);

  async function preview() {
    if (!active || !idle || !revision || blocked(permission) || request.current) return;
    consumed.current=key;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setFailure(undefined);
    const start = performance.now(), executedAt = Date.now();
    const command = previewCommand(target.collection);
    try {
      const response = await post<Execution>(connectionPath(connection.id)+'/execute', {
        database:target.database, command, target_revision:revision, document_preview:true,
        connection_revision:connection.runtime_revision ?? connection.updated_at,
      }, controller.signal);
      if (controller.signal.aborted) return;
      if (!Array.isArray((response?.result as Doc)?.documents) || response.context_id)
        throw new Error('未取得有效的预览结果。');
      const query:Query = {...target,mode:'query',command};
      const rows = rowsFrom(response.result);
      learn(query, rows);
      setSample({...appendBatch(emptyWindow,rows,false), query, executedAt,
        duration:Math.round(performance.now()-start), response:response.result});
    } catch (e) {
      if (controller.signal.aborted) return;
      if (e instanceof ApiError && e.code === 'TARGET_CHANGED') onChanged();
      else setFailure(e);
    } finally {
      if (request.current === controller) {
        request.current=undefined;
        setPending(false);
      }
    }
  }

  useEffect(() => {
    if (!active || !requested || consumed.current === key) return;
    const decision=autoPreviewDecision({requested, idle:idle && !invalid, loaded,
      optedIn:value.autoPreview, type, permission:permission.state, revision});
    if (decision === 'wait') return;
    consumed.current=key;
    if (decision === 'read') void preview();
  }, [key,active,requested,idle,invalid,loaded,value.autoPreview,type,permission.state,revision]);

  const setting = loaded && value.source && <Checkbox disabled={savingPreview !== undefined} checked={savingPreview ?? value.autoPreview} onChange={e =>
    save({autoPreview:e.target.checked, connection_id:connection.id, source:value.source!})}>
    打开此连接的集合时自动预览
  </Checkbox>;
  const intro = pending ? <Space role="status"><Spin size="small"/>正在读取文档预览<Button onClick={clear}>取消预览</Button></Space> :
    <div className="dq-intro">
      {failure ? <FailureAlert title="预览失败" error={errorText(failure)} feedback={feedbackFor(failure)}/> :
        <strong>{target.database}.{target.collection}</strong>}
      <span>{denied ? permission.reason : invalid ? '请先核对集合目标' : '尚未执行查询'}</span>
      {!denied && !invalid && <Space wrap>
        {idle && <Button type="primary" disabled={!revision || !!blocked(permission)} onClick={()=>void preview()}>预览 25 条</Button>}
        <Button aria-label="执行当前查询" disabled={!!blocked(permission)} onClick={run}>运行查询</Button>
      </Space>}
      {!denied && !invalid && idle && setting}
    </div>;
  return {sample, pending, clear, intro, setting, denied, refresh:idle?preview:undefined};
}
