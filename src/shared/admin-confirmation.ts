import { defaultTimeouts, type CommandTimeouts } from "./command-timeouts.js";
import type { Connection, User } from './api-model.js';
import type { JsonObject, MemberUpdateInput, Role } from './contracts.js';
import { review, type Destination } from './confirmation.js';

export function memberReview(before: User | null, input: MemberUpdateInput & { username?: string }) {
  const name = before?.username ?? input.username?.trim();
  const admin = input.is_admin ?? !!before?.is_admin, disabled = input.disabled ?? !!before?.disabled;
  const promote = admin && !before?.is_admin, reset = !!before && input.password !== undefined;
  const changes: string[] = [];
  if (promote) changes.push('授予平台管理员，可管理所有连接和团队授权');
  if (before?.is_admin && !admin) changes.push('取消平台管理员身份');
  if (disabled !== !!before?.disabled) changes.push(disabled ? '禁用此成员' : '启用此成员');
  if (reset) changes.push('重置密码');
  const action = !before ? '创建平台管理员' : changes.length > 1 ? '保存成员变更'
    : reset ? '重置成员密码' : promote ? '授予平台管理员' : before.is_admin !== admin ? '取消管理员身份'
      : disabled ? '禁用成员' : '启用成员';
  return review(null, ['member', before?.id, name, !!before?.is_admin, !!before?.disabled, admin, disabled, input.password],
    !before && !promote ? '创建成员' : action, promote || reset ? ['用户名', name] : before ? 'click' : 'direct',
    { danger: reset || disabled, detail: changes.join('，') + (before ? '。此成员需要重新登录。' : '。') });
}

const titles = { reader:'只读', editor:'数据编辑', admin:'连接管理员' };
export function grantReview(c: Destination & {read_only?: boolean | number}, user: User, oldRole: Role | null, role: Role | null) {
  const detail = [
    '直接授权　' + (oldRole ? titles[oldRole] : '无') + ' → ' + (role ? titles[role] : '无') + '。',
    user.is_admin && (user.disabled ? '启用后将通过平台管理员身份继承连接管理员权限。' : '此成员通过平台管理员身份仍拥有连接管理员权限。'),
    user.disabled && '账号已禁用，当前无法访问连接。',
    c.read_only && '连接已开启只读保护，所有成员均无法写入。',
  ].filter(Boolean).join('');
  return review(c, ['grant', user.id, user.username, user.is_admin, !!user.disabled, oldRole, role],
    role ? '保存授权' : '撤销授权', role === 'admin' && oldRole !== role ? ['用户名', user.username] : 'click',
    { danger: !role, detail });
}

function sameOptions(left:unknown,right:unknown):boolean {
  if (left === right) return true;
  if (!left || !right || typeof left!=='object' || typeof right!=='object' || Array.isArray(left)!==Array.isArray(right)) return false;
  return Object.keys(left).length===Object.keys(right).length && Object.entries(left).every(([key,value])=>
    Object.hasOwn(right,key) && sameOptions(value,(right as JsonObject)[key]));
}

type Edit = { name: string; timeouts?: Partial<CommandTimeouts>; uri?: string; options?: JsonObject; read_only?: boolean };
export function connectionReview(c: Pick<Connection,'id'|'name'|'updated_at'|'options'|'read_only'|'timeouts'>, input: Edit) {
  const readOnly = input.read_only ?? c.read_only;
  const changed = input.options !== undefined && !sameOptions(input.options,c.options ?? {});
  const current = c.timeouts ?? defaultTimeouts;
  const timeouts = { ...current, ...input.timeouts };
  const timingChanged = !sameOptions(timeouts, current);
  const interrupt = c.read_only !== readOnly || !!input.uri || changed || timingChanged;
  const detail = [
    c.name !== input.name.trim() && '更名为 ' + input.name.trim(),
    c.read_only !== readOnly && (readOnly ? '开启只读保护' : '关闭只读保护，允许按授权写入'),
    input.uri && '替换连接地址或凭据', changed && '更新驱动连接选项',
    timingChanged && '更新数据库通信超时',
  ].filter(Boolean).join('，');
  return review(c, ['connection', c.updated_at, input.name.trim(), readOnly, input.uri, input.options,
    ...(timingChanged ? [timeouts.query, timeouts.write, timeouts.structure] : [])], '保存连接',
    interrupt ? 'click' : 'direct', { detail: interrupt
      ? detail + '。运行配置变更会关闭该连接下所有登录的会话与订阅，回滚未提交事务，并清除相关工作台草稿。' +
        (input.uri || changed ? '目标地址或认证身份改变后，原查询历史和收藏保留在「其他来源」。仅修改密码不会划分新来源。' : '') : detail });
}

export function removeReview(c: Destination, files?:import('./managed-files.js').RemovalInventory) {
  const managed=!!files?.count;
  const fields=managed?['remove-connection',c.updated_at,files.digest,files.count,files.bytes]:['remove-connection'];
  return review(c, fields, '移除连接', ['连接名称', c.name], { danger: true,fullDelete:managed,
    detail: '同时移除本工具保存的授权、分组显示名称与说明、任务、上传文件和导出产物。MongoDB 账号、角色、授权和业务数据继续保留。' });
}
