import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Button, Checkbox, ConfigProvider, type GetRef } from 'antd';
import { CloseOutlined, ExclamationCircleFilled, InfoCircleFilled } from '@ant-design/icons';
import zhCN from 'antd/locale/zh_CN';
import { appTokens, titleColor } from '../../../shared/appearance';
import { desktopExitLabels } from '../../../shared/desktop-exit';
import type { DesktopPrompt, PromptBridge, PromptChoice } from '../../../shared/desktop-prompt';
import ExitDetails from '../ExitDetails';
import '../../shared/ui/dialog-metrics.css';
import './window.css';

declare global { interface Window { dbForesterPrompt: PromptBridge } }
const bridge = window.dbForesterPrompt;

function Prompt({ id, prompt }: { id: string; prompt: DesktopPrompt }) {
  const [remember, setRemember] = useState(false);
  const [sent, setSent] = useState<PromptChoice['action']>();
  const sentOnce = useRef(false);
  const cancel = useRef<GetRef<typeof Button>>(null);
  const view = useRef<HTMLDivElement>(null);
  const choose = (choice: PromptChoice) => {
    if (sentOnce.current) return;
    sentOnce.current = true;
    setSent(choice.action);
    bridge.choose(id, choice);
  };
  const dismiss = () => choose({ action: 'cancel' });
  const busy = !!sent;
  const close = prompt.kind === 'close';
  const tray = close && prompt.question.buttons.length === 3;
  const labels = prompt.kind === 'exit' ? desktopExitLabels(prompt.request.intent) : {
    title: prompt.question.title, cancel: prompt.question.buttons[0],
    confirm: prompt.question.buttons.at(-1), stopping: '正在退出…',
  };
  const stopping = sent === 'confirm' && prompt.kind === 'exit';
  useLayoutEffect(() => {
    cancel.current?.focus({ preventScroll: true });
    const parts = Array.from(view.current!.querySelectorAll<HTMLElement>('[data-measure]'));
    let height = 0;
    const observer = new ResizeObserver(() => {
      const next = Math.ceil(parts.reduce((total, part) => total + part.getBoundingClientRect().height, 0));
      if (next === height) return;
      height = next;
      bridge.layout(id, height);
    });
    parts.forEach(part => observer.observe(part, { box: 'border-box' }));
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); dismiss(); }
    };
    window.addEventListener('keydown', keyboard);
    return () => { observer.disconnect(); window.removeEventListener('keydown', keyboard); };
  }, [id]);

  let body: ReactNode;
  if (prompt.kind === 'exit') {
    body = <ExitDetails request={prompt.request} busy={busy} onReview={draftId => choose({ action: 'review', draftId })}/>;
  } else {
    body = <><p>{prompt.question.message}</p><p className="prompt-detail">{prompt.question.detail}</p></>;
  }
  return <div ref={view} className={'desktop-prompt' + (prompt.kind === 'exit' ? ' desktop-exit' : '')}
    role="dialog" aria-modal="true" aria-labelledby="prompt-title" style={{ fontFamily: appTokens.fontFamily }}>
    <header data-measure>
      <h1 id="prompt-title" style={{ color: titleColor }}>
        {close ? <InfoCircleFilled aria-hidden style={{ color: appTokens.colorPrimary }}/> : <ExclamationCircleFilled aria-hidden/>}
        {labels.title}
      </h1>
      <Button type="text" className="prompt-close" aria-label="关闭" icon={<CloseOutlined/>} disabled={busy} onClick={dismiss}/>
    </header>
    <main>
      <div data-measure className="prompt-content">{body}</div>
    </main>
    <footer data-measure>
      {close && <Checkbox checked={remember} disabled={busy} onChange={event => setRemember(event.target.checked)}>
        {prompt.question.checkboxLabel}
      </Checkbox>}
      <Button ref={cancel} aria-label={labels.cancel} disabled={busy} onClick={dismiss}>{labels.cancel}</Button>
      {tray && <Button type="primary" disabled={busy} onClick={() => choose({ action: 'tray', remember })}>
        {prompt.question.buttons[1]}
      </Button>}
      <Button type={tray ? 'default' : 'primary'} danger disabled={busy} loading={stopping}
        aria-label={stopping ? labels.stopping : labels.confirm}
        onClick={() => choose(close ? { action: 'confirm', remember } : { action: 'confirm' })}>
        {stopping ? labels.stopping : labels.confirm}
      </Button>
    </footer>
  </div>;
}

const root = createRoot(document.getElementById('root')!);
window.addEventListener('error', () => bridge.failed());
bridge.receive((id, prompt) => {
  root.render(<ConfigProvider locale={zhCN} theme={{ token: appTokens }}>
    <Prompt key={id} id={id} prompt={prompt}/>
  </ConfigProvider>);
});
