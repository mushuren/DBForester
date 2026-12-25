import ExitDetails from './ExitDetails';
import { reviewPendingEdit } from '../shared/workspace/pendingEdits';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button, Modal, type GetRef } from 'antd';
import { ExclamationCircleFilled } from '@ant-design/icons';
import { desktopExitLabels, type DesktopExitAction, type DesktopExitState } from '../../shared/desktop-exit';
import { desktop } from './bridge';
import { desktopLayer } from './layers';

export default function DesktopExitDialog({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const [state, setState] = useState<DesktopExitState>({ revision: -1, request: null });
  const [sending, setSending] = useState<'cancel' | 'confirm' | null>(null);
  const [error, setError] = useState('');
  const cancel = useRef<GetRef<typeof Button>>(null);
  const layer = useSyncExternalStore(desktopLayer.subscribe, desktopLayer.getSnapshot);
  const container = useCallback(() => layer ?? document.body, [layer]);
  useEffect(() => {
    let alive = true;
    const receive = (next: DesktopExitState) => {
      if (alive) setState(current => next.revision > current.revision ? next : current);
    };
    const unsubscribe = desktop!.onExitState(receive);
    void desktop!.getExitState().then(receive, () => {});
    return () => { alive = false; unsubscribe(); };
  }, []);
  const request = state.request;
  const currentId = useRef<string>(); currentId.current = request?.id;
  useEffect(() => { onOpenChange(!!request); }, [!!request, onOpenChange]);
  useEffect(() => { setSending(null); setError(''); }, [request?.id]);
  const stopping = sending === 'confirm' || request?.phase === 'stopping';
  const busy = !!sending || stopping;
  const respond = useCallback((action: DesktopExitAction) => {
    if (!request || (action !== 'shown' && busy)) return;
    if (action !== 'shown') setSending(action);
    void desktop!.respondToExit(request.id, action).then(accepted => {
      if (currentId.current !== request.id) return;
      if (!accepted) {
        setSending(null);
        void desktop!.getExitState().then(next => setState(current => next.revision > current.revision ? next : current), () => {});
      }
    }, () => { if (currentId.current === request.id) { setSending(null); setError('操作未完成，请重试。'); } });
  }, [request, busy]);
  useEffect(() => {
    if (!request) return;
    const keyboard = (event: KeyboardEvent) => {
      // Also prevent Escape from dismissing an underlying native JSON <dialog>.
      if (event.key === 'Escape' || event.key === 'F10') {
        event.preventDefault(); event.stopImmediatePropagation();
        if (event.key === 'Escape') respond('cancel');
      }
    };
    window.addEventListener('keydown', keyboard, true);
    return () => window.removeEventListener('keydown', keyboard, true);
  }, [request, respond]);
  async function review(id: string) {
    if(!request||busy)return;
    setSending('cancel');
    try {
      if(await desktop!.respondToExit(request.id,'cancel')) await reviewPendingEdit(id);
      else {setSending(null);setError('退出确认已更新，请重新查看。');}
    } catch {setSending(null);setError('未能取消退出，请重试。');}
  }
  if (!request) return null;
  const labels = desktopExitLabels(request.intent);
  return <Modal key={request.id} open centered width={520} getContainer={container}
    rootClassName="desktop-exit" zIndex={1400} maskClosable={false} keyboard={false}
    closable={!busy} onCancel={() => respond('cancel')}
    title={<span className="desktop-exit-title"><ExclamationCircleFilled aria-hidden="true"/>{labels.title}</span>}
    afterOpenChange={open => { if (open) { cancel.current?.focus(); respond('shown'); } }}
    footer={<><Button ref={cancel} aria-label={labels.cancel} loading={sending === 'cancel'} disabled={busy} onClick={() => respond('cancel')}>{labels.cancel}</Button>
      <Button type="primary" danger aria-label={stopping ? labels.stopping : labels.confirm} loading={stopping} disabled={busy} onClick={() => respond('confirm')}>
        {stopping ? labels.stopping : labels.confirm}
      </Button></>}>
    <ExitDetails request={request} busy={busy} error={error} onReview={id => void review(id)}/>
  </Modal>;
}
