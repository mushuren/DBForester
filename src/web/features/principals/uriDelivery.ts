import type { DesktopBridge } from '../../../shared/desktop';
import type { UriProfile } from '../../../shared/uri-profile';
import { api, ApiError, connectionPath, loginGeneration } from '../../shared/api/api';
import { resultOutcome, scalarText } from '../../shared/api/json';
import type { Connection, Execution } from '../../shared/types';
import { readPrincipal } from './principalApi';
import { canonical, type PrincipalAction, type PrincipalIdentity } from './principalModel';
import { businessDatabases, type userUri } from './userUri';

// A missing operation outcome is normal for direct commands. Require the
// MongoDB acknowledgement as well as the absence of an uncertain outcome.
export function passwordOutcome(response: Execution) {
  const status = resultOutcome(response);
  if (status && status !== 'succeeded') return status;
  const result = response.result as Record<string, unknown> | undefined;
  return result && Number(scalarText(result.ok)) === 1 && !result.writeConcernError && !result.writeErrors
    ? 'succeeded' : 'unknown';
}

export function confirmedPassword(target: PrincipalIdentity, action: PrincipalAction, status: string,
  password: unknown, digestPassword?: unknown) {
  if (target.kind !== 'users' || target.database === '$external' || digestPassword === false ||
      typeof password !== 'string' || !password) return;
  if ((action === 'create' && status === 'verified') || (action === 'reset_password' && status === 'acknowledged')) {
    return password;
  }
}

export function deliveryRequest(connection: Connection, target: PrincipalIdentity, userId?: unknown) {
  return { target, userId, revision: connection.runtime_revision ?? connection.updated_at, session: loginGeneration() };
}
export type DeliveryRequest = ReturnType<typeof deliveryRequest>;
export class DeliveryInvalid extends Error {}
export const changedConnection = '连接配置已变化，请刷新后重新加载。';
export const deniedDelivery = '当前没有查看该用户连接信息的权限。';

export function externalReason(user: {db: string; mechanisms?: unknown}) {
  if (user.db === '$external' || (Array.isArray(user.mechanisms) && user.mechanisms.length &&
      user.mechanisms.every(name => ['MONGODB-X509','GSSAPI','PLAIN','MONGODB-AWS','MONGODB-OIDC'].includes(name)))) {
    return '此账号使用外部身份认证，请使用对应的外部认证方式连接。';
  }
}

export type DeliveryContent = 'password' | 'uri' | 'template';
export function deliveryText(kind: DeliveryContent, uri: ReturnType<typeof userUri> | undefined, password: string) {
  if (kind === 'password') return password;
  if (!uri) throw new Error('请先检查连接信息。');
  return kind === 'template' ? uri.template : uri.complete(password);
}

export async function checkDelivery(request: DeliveryRequest, signal: AbortSignal) {
  const { target, revision, session } = request;
  function ensureCurrent() {
    signal.throwIfAborted();
    if (session !== loginGeneration()) throw new DeliveryInvalid('登录状态已变化，请重新打开。');
  }
  ensureCurrent();
  const restriction = externalReason({db: target.database});
  if (restriction) throw new DeliveryInvalid(restriction);
  try {
    const user = await readPrincipal(target, signal);
    ensureCurrent();
    if (!user) throw new DeliveryInvalid('该用户已不存在，请刷新列表。');
    const external = externalReason(user);
    if (external) throw new DeliveryInvalid(external);
    if (request.userId !== undefined && canonical(user.userId) !== canonical(request.userId)) {
      throw new DeliveryInvalid('该用户身份已变化，请刷新列表后重新打开。');
    }
    const profile = await api<UriProfile>(connectionPath(target.connectionId) + '/uri-profile', { signal, cache: 'no-store' });
    ensureCurrent();
    if (profile.runtime_revision !== revision) throw new DeliveryInvalid(changedConnection);
    return { profile, databases: businessDatabases(user.inheritedPrivileges), userId: user.userId };
  } catch (error) {
    ensureCurrent();
    if (error instanceof ApiError) {
      if ([401,403].includes(error.status) || error.code === 'PERMISSION_CHANGED') throw new DeliveryInvalid(deniedDelivery);
      if (error.status === 404 || error.code === 'CONNECTION_CHANGED') throw new DeliveryInvalid(changedConnection);
    }
    throw error;
  }
}

export async function writeClipboard(text: string, clipboard?: Pick<Clipboard, 'writeText'>,
  desktop?: Pick<DesktopBridge, 'copyPrincipalText'>) {
  try {
    if (desktop) return await desktop.copyPrincipalText(text);
    if (!clipboard) return false;
    await clipboard.writeText(text);
    return true;
  } catch {
    // Never echo clipboard contents or native errors.
    return false;
  }
}
