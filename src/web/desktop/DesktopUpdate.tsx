import { useEffect, useState } from 'react';
import { Button, Progress } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import type { DesktopUpdateCommand, DesktopUpdateState } from '../../shared/desktop-updates';
import { desktop } from './bridge';

export default function DesktopUpdate({ onLater }: { onLater: () => void }) {
  const [state, setState] = useState<DesktopUpdateState>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    const accept = (next: DesktopUpdateState) => { if (active) setState(old => !old || next.revision >= old.revision ? next : old); };
    const stop = desktop!.onUpdateState(accept);
    void desktop!.getUpdateState().then(accept, () => { if (active) setError('暂时无法读取更新状态，请重新打开此窗口。'); });
    return () => { active = false; stop(); };
  }, []);
  const run = (command: DesktopUpdateCommand) => {
    setError('');
    void desktop!.runUpdateCommand(command).catch(() => setError('操作未完成，请稍后重试。'));
  };
  const status = state?.status;
  const unavailable = status === 'unconfigured' || status === 'unsupported';
  const checking = !state || status === 'checking';
  const checkable = status === 'idle' || status === 'upToDate' || unavailable;
  return <section className="desktop-update" aria-label="版本更新">
    <div role="status" aria-live="polite">
      {error || state?.message || (status === 'checking' ? '正在检查更新…' : status === 'upToDate' ? '已是最新版本'
        : status === 'available' ? `发现新版本 ${state?.version}` : status === 'downloading' ? `正在下载 ${state?.version}`
        : status === 'downloaded' ? `${state?.version} 已准备就绪` : status === 'installing' ? '正在准备安装更新…' : '')}
    </div>
    {state?.notes && ['available', 'downloading', 'downloaded'].includes(state.status) && <p className="desktop-update-notes">{state.notes}</p>}
    {status === 'downloading' && <Progress percent={Math.round(state?.progress ?? 0)} size="small"/>}
    <div className="desktop-update-actions">
      {(checkable || checking) && <Button icon={<ReloadOutlined/>} loading={checking} disabled={!state || unavailable} onClick={() => run('check')}>检查更新</Button>}
      {status === 'available' && <><Button type="primary" onClick={() => run('download')}>下载更新</Button><Button onClick={onLater}>暂不更新</Button></>}
      {status === 'downloading' && <Button onClick={() => run('cancel')}>取消下载</Button>}
      {status === 'downloaded' && <><Button type="primary" onClick={() => run('install')}>重启并更新</Button><Button onClick={onLater}>稍后</Button></>}
      {status === 'installing' && <Button type="primary" loading disabled>正在准备更新</Button>}
      {status === 'error' && <Button onClick={() => run(state?.retry ?? 'check')}>重试</Button>}
    </div>
  </section>;
}
