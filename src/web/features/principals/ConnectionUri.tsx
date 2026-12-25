import { EyeInvisibleOutlined, EyeOutlined } from '@ant-design/icons';
import { Alert, App, AutoComplete, Button, Input, Spin, Tag, Typography, type InputRef } from 'antd';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AppModal } from '../../shared/ui/overlays';
import type { UriProfile } from '../../../shared/uri-profile';
import type { Connection } from '../../shared/types';
import { desktop } from '../../desktop/bridge';
import { loginGeneration } from '../../shared/api/api';
import { usePageActive, usePageLeave } from '../../shared/workspace/activity';
import { usePermissions } from '../../shared/workspace/usePermissions';
import { principalAccess } from './principalAccess';
import { changedConnection, checkDelivery, DeliveryInvalid, deniedDelivery, deliveryText, writeClipboard, type DeliveryContent as Content, type DeliveryRequest } from './uriDelivery';
import { userUri } from './userUri';

type Details = Awaited<ReturnType<typeof checkDelivery>>;
interface Props {
  dialog?: boolean;
  connection: Connection;
  request: DeliveryRequest;
  issued?: string;
  databases: string[];
  onClose: () => void;
}

function RoutingOptions({ profile, address, onChange, disabled }: {
  profile: UriProfile;
  address: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  const original = profile.hosts.join(',');
  const srv = profile.scheme === 'mongodb+srv';
  const { replicaSet, tls, directConnection, loadBalanced } = profile.options;
  return <details className="uri-options">
    <summary>连接选项{address !== original && <Tag color="orange">自定义地址</Tag>}</summary>
    <div className="uri-field">
      <span>服务器地址</span>
      <Input aria-label="服务器地址" autoComplete="off" disabled={disabled} value={address}
        placeholder={srv ? 'SRV 域名' : '主机和端口，多个地址用逗号分隔'} onChange={e => onChange(e.target.value)} />
    </div>
    <div className="uri-routing">
      <span>{srv ? 'MongoDB SRV 连接' : 'MongoDB 标准连接'}</span>
      {replicaSet && <span>副本集 {replicaSet}</span>}
      <span>TLS {(tls ?? srv) ? '已启用' : '未启用'}</span>
      {directConnection && <span>直连节点</span>}
      {loadBalanced && <span>负载均衡</span>}
      <Button size="small" type="link" disabled={disabled || address === original} onClick={() => onChange(original)}>恢复原连接地址</Button>
    </div>
  </details>;
}

export default function ConnectionUri({ dialog, connection, request, issued, databases: knownDatabases, onClose }: Props) {
  const { message } = App.useApp();
  const active = usePageActive();
  const access = usePermissions(connection, request.target.database);
  const decision = access.check(principalAccess(request.target));
  const denied = connection.role !== 'admin' || decision.state === 'denied' || decision.state === 'unsupported';
  const changed = request.target.connectionId !== connection.id || request.revision !== (connection.runtime_revision ?? connection.updated_at);
  const checking = decision.state === 'checking';
  const [details, setDetails] = useState<Details>();
  const [database, setDatabase] = useState<string>();
  const [visible, setVisible] = useState<Content>();
  const [manual, setManual] = useState<Content>();
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController>();
  const preview = useRef<HTMLElement>(null);
  const issuedInput = useRef<InputRef>(null);
  const [typedPassword, setTypedPassword] = useState('');
  const [customAddress, setCustomAddress] = useState<string>();
  const password = issued ?? typedPassword;
  const selected = database ?? details?.databases.initial ?? '';

  function hide() {
    setVisible(undefined);
    setManual(undefined);
  }
  function invalidate(reason: string) {
    onClose();
    void message.warning(reason);
  }
  function stop() {
    pending.current?.abort();
    pending.current = undefined;
  }
  usePageLeave(stop);

  // Read permissions, account identity and the current routing configuration
  // again immediately before handing a secret to the user or the clipboard.
  async function verify(action?: (signal: AbortSignal) => Promise<void>) {
    if (pending.current || !active || checking || denied || changed) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setFailure('');
    try {
      const current = await checkDelivery({ ...request, userId: details?.userId ?? request.userId }, controller.signal);
      if (controller.signal.aborted) return;
      if (details && JSON.stringify(details.databases) !== JSON.stringify(current.databases)) {
        throw new DeliveryInvalid('该用户的数据库授权已变化，请重新核对。');
      }
      setDetails(current);
      await action?.(controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return;
      hide();
      if (error instanceof DeliveryInvalid) invalidate(error.message);
      else setFailure('暂时无法核对用户和连接信息，请重新加载。');
    } finally {
      if (pending.current === controller) {
        pending.current = undefined;
        setBusy(false);
      }
    }
  }

  useLayoutEffect(() => {
    if (!active) return;
    if (denied || changed || request.session !== loginGeneration()) {
      invalidate(denied ? deniedDelivery : changedConnection);
      return;
    }
    if (!checking) void verify();
    return stop;
  }, [request, active, checking, denied, changed]);

  useLayoutEffect(() => {
    const refresh = () => { if (!document.hidden && details) void verify(); };
    const conceal = () => setVisible(undefined);
    window.addEventListener('focus', refresh);
    window.addEventListener('blur', conceal);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('blur', conceal);
    };
  }, [request, details, active, checking, denied, changed]);

  useLayoutEffect(() => {
    // Select only after the user opts into the manual, unmasked fallback.
    if (!manual || visible !== manual) return;
    if (manual === 'password') issuedInput.current?.focus({ cursor: 'all' });
    else if (preview.current) {
      preview.current.focus();
      window.getSelection()?.selectAllChildren(preview.current);
    }
  }, [manual, visible]);

  function render(body: ReactNode, footer: ReactNode = null) {
    if (!dialog) return body;
    return <AppModal title="复制连接 URI" width={590} open footer={footer} onCancel={onClose}>{body}</AppModal>;
  }

  if (failure) return render(<Alert showIcon type="warning" message={failure}
    action={<Button size="small" loading={busy} onClick={() => void verify()}>重新加载</Button>} />);
  if (!details || checking || denied || changed || !active) return render(<Spin size="small" aria-label="正在核对连接信息" />);

  const { profile, databases } = details;
  const address = customAddress ?? profile.hosts.join(',');
  const choices = databases.choices.length ? databases.choices : knownDatabases;
  let uri: ReturnType<typeof userUri> | undefined;
  let invalid = '';
  try { uri = userUri(profile, request.target, selected, address); }
  catch (error) { invalid = (error as Error).message; }

  const showTemplate = !password || visible === 'template';
  const passwordError = /[\0\ud800-\udfff]/u.test(password);
  const complete = !!password && !passwordError && !!uri;
  function deliver(kind: Content, reveal = false) {
    if (visible === kind && reveal) { setVisible(undefined); return; }
    if ((kind === 'uri' && !complete) || (kind === 'template' && !uri)) return;
    void verify(async signal => {
      if (reveal) { if (!document.hidden) setVisible(kind); return; }
      hide();
      const copied = await writeClipboard(deliveryText(kind, uri, password), navigator.clipboard, desktop);
      if (signal.aborted) return;
      if (!copied) { setManual(kind); return; }
      void message.success(kind === 'password' ? '密码已复制' :
        kind === 'template' ? 'URI 模板已复制，请替换密码占位符' : '完整 URI 已复制，包含登录密码，请妥善保管');
    });
  }

  function eye(kind: Content, label: string) {
    const shown = visible === kind;
    return <Button size="small" type="text" icon={shown ? <EyeInvisibleOutlined /> : <EyeOutlined />}
      disabled={busy || (kind === 'uri' && !complete)} aria-pressed={shown} aria-label={(shown ? '隐藏' : '显示') + label}
      onClick={() => deliver(kind, true)} />;
  }

  const actions = <div className="uri-actions">
    {busy && <span className="uri-checking" role="status"><Spin size="small" />正在核对连接信息</span>}
    {issued ? <Button disabled={busy} onClick={() => deliver('password')}>复制密码</Button> : <>
      <Button onClick={onClose}>取消</Button>
      <Button disabled={busy || !uri} onClick={() => deliver('template')}>复制模板</Button>
    </>}
    <Button type="primary" disabled={busy || !complete} onClick={() => deliver('uri')}>
      {issued ? '复制完整 URI（含密码）' : '复制完整 URI'}
    </Button>
  </div>;
  return render(<div className="connection-uri" aria-busy={busy}>
    {!issued && <div className="uri-account">
      <div><span>用户名</span><strong>{request.target.name}</strong></div>
      <div><span>认证数据库</span><strong>{request.target.database}</strong></div>
    </div>}
    <div className="uri-field">
      <span>默认数据库</span>
      <AutoComplete aria-label="默认数据库" allowClear disabled={busy} value={selected} placeholder="可选，选择或输入数据库名称"
        options={choices.map(value => ({ value }))} onChange={value => { hide(); setDatabase(value ?? ''); }} />
    </div>
    <div className="uri-field">
      <span>登录密码</span>
      {issued ? <Input ref={issuedInput} aria-label="本次设置的密码" readOnly autoComplete="off" value={visible === 'password' ? password : '••••••••'}
        suffix={eye('password', '登录密码')} onFocus={e => e.target.select()} /> :
        <div>
          <Input.Password aria-label="登录密码" autoComplete="new-password" disabled={busy} value={typedPassword}
            placeholder="可选，填写后生成完整 URI" onChange={e => { hide(); setTypedPassword(e.target.value); }}
            visibilityToggle={{visible:visible === 'password',onVisibleChange:shown => setVisible(shown ? 'password' : undefined)}} />
          {password && <Typography.Text className="uri-note" type={passwordError ? 'danger' : 'secondary'}>
            {passwordError ? '密码中含有无效字符。' : '手动输入，未验证密码是否有效。'}
          </Typography.Text>}
        </div>}
    </div>
    <div className="uri-field">
      <span>连接 URI</span>
      {uri ? <div className="uri-preview">
        <code ref={preview} tabIndex={-1} aria-label="连接 URI">{showTemplate ? uri.template : visible === 'uri' && complete ? uri.complete(password) : uri.masked}</code>
        {password && eye('uri', '完整 URI')}
      </div> : <Typography.Text type="danger" role="alert">{invalid}</Typography.Text>}
    </div>
    <RoutingOptions profile={profile} address={address} disabled={busy} onChange={value => { hide(); setCustomAddress(value); }} />
    {uri?.local && <Typography.Text type="warning">地址指向本机，接收方可能无法直接连接。</Typography.Text>}
    {profile.warnings.map(text => <Typography.Text key={text} type="warning">{text}</Typography.Text>)}
    {manual && <Alert type="warning" showIcon message="无法访问剪贴板。请选中内容，手动复制。"
      action={visible !== manual && <Button size="small" disabled={busy} onClick={() => deliver(manual, true)}>显示并手动复制</Button>} />}
    {!dialog && actions}
    {issued && <Typography.Text type="secondary">关闭后将不再保留本次设置的密码。</Typography.Text>}
  </div>, actions);
}
