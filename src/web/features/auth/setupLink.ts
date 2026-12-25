import {packageName, resetConfirmation} from '../../../shared/brand';
import {Value} from '@sinclair/typebox/value';
import {SetupSchema} from '../../../../src/shared/contracts';
export const setupTokenStorageKey = `${packageName}.setup-token`;
export {resetConfirmation};

type TokenStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type SetupLocation = Pick<Location, 'hash' | 'pathname' | 'search'>;
type SetupHistory = Pick<History, 'replaceState'>;

export function clearSetupToken(storage: TokenStorage): void {
  try { storage.removeItem(setupTokenStorageKey); } catch { /* Private mode may disable storage. */ }
}

function validToken(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256;
}

function saveSetupToken(token: string | null, storage: TokenStorage): string | null {
  clearSetupToken(storage);
  if (token) {
    try { storage.setItem(setupTokenStorageKey, token); } catch { /* Keep it in React state for this page. */ }
  }
  return token;
}

export function resetPayload(challenge: unknown, confirmation: string) {
  if (!validToken(challenge)) throw new Error('重置确认已失效，请重新获取确认后再试。');
  if (confirmation !== resetConfirmation) throw new Error('请输入完整的重置确认文字。');
  return { challenge, confirmation };
}

export function acceptResetResult(value: unknown, storage: TokenStorage): string {
  const result = value as { initialized?: unknown; setup_token?: unknown } | null;
  if (!result || result.initialized !== false || !validToken(result.setup_token)) {
    throw new Error('未收到完整的重置结果，请刷新页面确认状态；如需首次设置，请使用启动终端显示的链接。');
  }
  saveSetupToken(result.setup_token, storage);
  return result.setup_token;
}

export function consumeSetupLink(location: SetupLocation, history: SetupHistory, storage: TokenStorage): string | null {
  const parameters = new URLSearchParams(location.hash.replace(/^#/, ''));
  if (parameters.has('setup_token')) {
    const tokens = parameters.getAll('setup_token');
    const token = tokens.length === 1 && validToken(tokens[0]) ? tokens[0] : null;
    // The fragment never goes to the server; remove it from the address bar and
    // current history entry before the page renders any setup controls.
    history.replaceState(null, '', location.pathname + location.search);
    return saveSetupToken(token, storage);
  }
  try { return storage.getItem(setupTokenStorageKey); } catch { return null; }
}

export function setupPayload(values: { username: string; password: string; confirm_password?: string }, token: string | null) {
  if (!token) throw new Error('请使用启动终端显示的首次设置链接打开此页面。');
  const username = values.username.trim();
  if (!username) throw new Error('请输入用户名。');
  if (values.password.length < 12 || values.password.length > 1024) throw new Error('密码长度必须为 12–1024 个字符。');
  if (values.confirm_password !== values.password) throw new Error('两次输入的密码不一致。');
  const payload={username,password:values.password,setup_token:token};
  if(!Value.Check(SetupSchema,payload))throw new Error('管理员设置参数不完整。');
  return payload;
}
