import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Button, Spin, Tag } from 'antd';
import { AppModal } from './overlays';
import { CheckOutlined, CopyOutlined } from '@ant-design/icons';
import { formatAppInfo, versionLabel, type AppInfo } from '../../../shared/app-info';
import { productName } from '../../../shared/brand';
import { desktop } from '../../desktop/bridge';
import { api } from '../api/api';
import { BrandIcon } from './Brand';
import { copyText } from './clipboard';
import './AboutDialog.css';

const systems: Record<string, string> = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };

interface AboutDialogProps {
  open: boolean;
  onClose: () => void;
  getContainer?: () => HTMLElement;
  children?: ReactNode;
}

export default function AboutDialog({ open, onClose, getContainer, children }: AboutDialogProps) {
  const [info, setInfo] = useState<AppInfo>();
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const request = useRef<AbortController | null>(null);
  const closeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setInfo(undefined);
    setError('');
    setCopied(false);
    const load = desktop ? desktop.getInfo() : api<AppInfo>('/app/info', { signal });
    void load.then(data => {
      if (signal.aborted) return;
      if (!data?.build || typeof data.version !== 'string') throw new Error('Invalid application info');
      setInfo(data);
    }).catch(() => {
      if (!signal.aborted) setError('暂时无法读取软件信息，请重试。');
    });
    return () => controller.abort();
  }, [open, attempt]);

  const retry = () => {
    // The retry button disappears during loading. Keep Escape within the dialog.
    closeButton.current?.focus({ preventScroll: true });
    setAttempt(n => n + 1);
  };

  const copy = async () => {
    const signal = request.current?.signal;
    if (!info || !signal || signal.aborted) return;
    setError('');
    setCopied(false);
    try {
      if (desktop) await desktop.copyInfo();
      else await copyText(formatAppInfo(info, '服务端系统'));
      if (!signal.aborted) setCopied(true);
    } catch {
      if (!signal.aborted) setError('复制失败，请重试。');
    }
  };

  const label = info && versionLabel(info.version);
  // DesktopShell restores the editor and its selection, not the title bar trigger.
  return <AppModal title={<span className="app-about-title"><BrandIcon size={36}/>关于 {productName}</span>}
    open={open} width={480} rootClassName="app-about" getContainer={getContainer} centered destroyOnHidden
    focusTriggerAfterClose={!desktop} onCancel={onClose}
    footer={<>
      <Button icon={copied ? <CheckOutlined/> : <CopyOutlined/>} disabled={!info} onClick={copy}>
        {copied ? '已复制' : '复制信息'}
      </Button>
      <Button ref={closeButton} type="primary" onClick={onClose}>关闭</Button>
    </>}>
    {error && <Alert type="error" showIcon message={error}
      action={!info && <Button size="small" onClick={retry}>重试</Button>}/>}
    {!info && !error && <div className="app-about-loading"><Spin/></div>}
    {info && <>
      <div data-dialog-drag="intro">
        <p className="app-about-description">{info.description}</p>
        <div className="app-about-version"><strong>版本 {info.version}</strong>{label && <Tag>{label}</Tag>}</div>
      </div>
      <div className="app-about-technical">
        <dl className="app-about-details">
          <dt data-dialog-drag>{desktop ? '系统' : '服务端系统'}</dt><dd>{systems[info.platform] ?? info.platform} · {info.arch}</dd>
          <dt data-dialog-drag>构建时间</dt><dd>{info.build.builtAt ? new Date(info.build.builtAt).toLocaleString(undefined, { timeZoneName: 'short' }) : '未提供'}</dd>
          <dt data-dialog-drag>提交标识</dt><dd className="app-about-commit">{info.build.commit ?? '未提供'}</dd>
        </dl>
      </div>
      {children}
    </>}
  </AppModal>;
}
