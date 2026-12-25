import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { readCommand, writesPipeline } from './command-read.js';
import type { Confirmation, JsonObject, ToolSpec } from './contracts.js';

export type Destination = { id: string; name: string; updated_at?: number; runtime_revision?: number | null };
export type Requirement = {
  level: 'direct' | 'click' | 'text';
  action: string;
  target: string;
  label?: string;
  expected?: string;
  detail?: string;
  fullDelete?: boolean;
  danger?: boolean;
};
type Subject = [label: string, name: unknown];

// Bind the exact wire operation, preserving BSON field order. This fingerprint
// detects stale reviews; it is not a credential or a substitute for permissions.
export function review(connection: Destination | null, operation: unknown, action: string,
  subject: Subject | 'direct' | 'click', extra: Pick<Requirement, 'detail' | 'fullDelete' | 'danger'> = {}): Requirement {
  if (subject === 'direct') return { level: subject, action, target: '', ...extra };
  const target = bytesToHex(sha256(JSON.stringify([connection?.id, connection?.runtime_revision ?? connection?.updated_at, operation])));
  if (typeof subject === 'string') return { level: subject, target, action, ...extra };
  const [label, value] = subject;
  const usable = typeof value === 'string' && value.trim() && value.length <= 256 && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value);
  if (!usable && !connection) {
    // Platform members have no connection. Escape control characters that a single-line field cannot accept.
    return { level:'text', target, action, label, expected:JSON.stringify(value ?? ''), ...extra };
  }
  return { level: 'text', target, action, label: usable ? label : '连接名称',
    expected: usable ? value : connection?.name, ...extra };
}
export function responseFor(rule: Requirement, value = '', scope = false): Confirmation | undefined {
  if (rule.level === 'direct') return undefined;
  return { kind: rule.level, target: rule.target, ...(rule.level === 'text' ? { value } : {}), ...(rule.fullDelete ? { scope } : {}) };
}
export function matches(rule: Requirement, result?: Confirmation): boolean {
  if (rule.level === 'direct') return result === undefined;
  return result?.kind === rule.level && result.target === rule.target &&
    (rule.level === 'click' ? result.value === undefined : !!rule.expected && result.value === rule.expected) &&
    (rule.fullDelete ? result.scope === true : result.scope === undefined);
}

const obj = (v: unknown): JsonObject => v && typeof v === 'object' && !Array.isArray(v) ? v as JsonObject : {};
const items = (v: unknown) => Array.isArray(v) ? v.map(obj) : [];
function numeric(value: unknown) {
  const v = obj(value);
  return Number(v.$numberInt ?? v.$numberLong ?? v.$numberDouble ?? v.$numberDecimal ?? value);
}
const empty = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length;
const destructive = { danger: true };
const full = { ...destructive, fullDelete: true };
const userActions: Record<string, string> = {
  createUser: '创建账号', dropUser: '删除账号', updateUser: '保存账号修改',
  grantRolesToUser: '授予角色', revokeRolesFromUser: '撤销角色',
};
const roleActions: Record<string, string> = {
  createRole: '创建角色', dropRole: '删除角色', updateRole: '保存角色修改',
  grantRolesToRole: '授予继承角色', revokeRolesFromRole: '撤销继承角色',
  grantPrivilegesToRole: '授予权限', revokePrivilegesFromRole: '撤销权限',
};

export interface CommandRequest {
  database: string; command: JsonObject; node?: string; context_id?: string; mode?: string; target_revision?: string;
}
export function commandReview(c: Destination, req: CommandRequest): Requirement {
  const { database, command: cmd, node, context_id, mode = 'operation' } = req;
  const name = Object.keys(cmd)[0], value = cmd[name];
  const base = ['command', database, mode, node, context_id, cmd];
  if (req.target_revision !== undefined) base.push(req.target_revision);
  const make = (action: string, subject: Subject | 'direct' | 'click', extra = {}): Requirement =>
    review(c, base, action, subject, extra);
  const collection: Subject = ['集合名称', value];
  const connection: Subject = ['连接名称', c.name];
  const index = (v: unknown): Subject => ['索引名称', v === '*' ? undefined : v];
  if (Object.hasOwn(userActions, name)) {
    const action = name === 'updateUser' && 'pwd' in cmd ? '重置密码' : userActions[name];
    return make(action, ['用户名', value], name === 'dropUser'
      ? { ...destructive, detail: '删除后，使用该账号的应用将无法重新登录。' } : { danger: name === 'revokeRolesFromUser' });
  }
  if (Object.hasOwn(roleActions, name)) return make(roleActions[name], ['角色名称', value], { danger: name === 'dropRole' });
  switch (name) {
    case 'dropDatabase': return make('删除数据库', ['数据库名称', database], { ...full, detail: '将删除此数据库的全部集合、文档和索引，无法撤销。' });
    case 'drop': return make('删除集合', collection, { ...full, detail: '将删除此集合的全部文档和索引，无法撤销。' });
    case 'delete': {
      const all = items(cmd.deletes).some(d => empty(d.q) && numeric(d.limit) === 0);
      const many = items(cmd.deletes).some(d => numeric(d.limit) === 0);
      return make(all ? '删除全部文档' : many ? '批量删除文档' : '删除文档', collection, all
        ? { ...full, detail: '筛选条件为空，将删除集合中的全部文档，包含尚未加载到页面的文档。此操作无法撤销。' }
        : { ...destructive, detail: many
          ? '将删除所有匹配文档，查询的跳过条数、返回上限和分页均不限制删除范围。此操作无法撤销。'
          : '每个删除条件最多删除一条匹配文档。此操作无法撤销。' });
    }
    case 'update': {
      const changes = items(cmd.updates);
      const single = changes.length === 1 && (changes[0].multi === false || changes[0].multi === undefined);
      return single ? make('保存文档修改', 'click') : make('批量更新文档', collection, { detail: '将更新所有匹配的文档，查询的跳过条数、返回上限和分页均不限制更新范围。' });
    }
    case 'insert': return make('插入文档', 'click', { detail: '将插入 ' + items(cmd.documents).length + ' 条文档。' });
    case 'findAndModify': return cmd.remove ? make('删除文档', collection, destructive) : make('保存文档修改', 'click');
    case 'bulkWrite': {
      const ops = items(cmd.ops), ns = items(cmd.nsInfo);
      const used = new Set(ops.map(op => ns[numeric(op.insert ?? op.update ?? op.delete)]?.ns));
      const target = [...used][0];
      const all = ops.some(op => 'delete' in op && Boolean(op.multi) && (op.filter === undefined || empty(op.filter)));
      const low = ops.length && (ops.every(op => 'insert' in op && !('delete' in op || 'update' in op)) ||
        (ops.length === 1 && 'update' in ops[0] && !('delete' in ops[0]) && !ops[0].multi));
      return make('执行批量写入', low ? 'click' : used.size === 1 && typeof target === 'string'
        ? ['集合名称', target.slice(target.indexOf('.') + 1)] : connection,
        all ? { ...full, detail: '包含清空集合的操作，将删除全部文档，无法撤销。' } : { danger: !low });
    }
    case 'aggregate':
      if (writesPipeline(cmd.pipeline)) {
        const writes = items(cmd.pipeline).filter(s => '$out' in s || '$merge' in s);
        const output = writes[0]?.$out ?? obj(writes[0]?.$merge).into ?? writes[0]?.$merge;
        const coll = typeof output === 'string' ? output : obj(output).coll;
        return make('写入聚合结果', writes.length === 1 ? ['集合名称', coll] : connection,
          { ...destructive, detail: writes.length === 1 && typeof coll === 'string'
            ? '写入目标为 ' + (obj(output).db ?? database) + '.' + coll + '，请核对覆盖范围。' : '请核对所有写入目标。' });
      }
      break;
    case 'create': return 'expireAfterSeconds' in cmd ? make('创建自动过期集合', collection) : make('确认创建', 'click');
    case 'renameCollection': return cmd.dropTarget ? make('覆盖目标集合', ['集合名称', typeof cmd.to === 'string' ? cmd.to.slice(cmd.to.indexOf('.')+1) : undefined], full) : make('重命名集合', 'click');
    case 'createIndexes': {
      const indexes = items(cmd.indexes);
      return indexes.some(i => 'expireAfterSeconds' in i)
        ? make('创建 TTL 索引', index(indexes.length === 1 ? indexes[0].name : undefined), { detail: '到期文档可能被自动删除。' })
        : make('创建索引', 'click');
    }
    case 'collMod':
      if ('expireAfterSeconds' in obj(cmd.index)) return make('修改 TTL 索引', index(obj(cmd.index).name), { detail: '到期文档可能被自动删除。' });
      if ('expireAfterSeconds' in cmd) return make('修改自动过期时间', collection);
      return make('hidden' in obj(cmd.index) ? obj(cmd.index).hidden ? '隐藏索引' : '显示索引' : '保存集合配置', 'click');
    case 'dropIndexes': return make('删除索引', index(cmd.index), destructive);
    case 'validate': return cmd.repair ? make('修复集合', collection, destructive) : make('验证集合与索引', 'click');
    case 'commitTransaction': return make('提交事务', 'click', { detail: '事务中的写入将提交到 MongoDB。' });
    case 'abortTransaction': return make('回滚事务', 'click', destructive);
    case 'endSessions': return make('关闭上下文', 'click', destructive);
    case 'getMore': case 'refreshSessions': case 'startSession': case 'killCursors': return make(name, 'direct');
    case 'dropAllUsersFromDatabase': case 'dropAllRolesFromDatabase':
      return make(name === 'dropAllUsersFromDatabase' ? '删除全部用户' : '删除全部角色', ['数据库名称', database], destructive);
    case 'profile': if (numeric(value) === -1) return make('查看 Profiler 状态', 'direct'); break;
  }
  if (readCommand(cmd, item => Object.keys(item)[0])) return make(name, 'direct');
  return make('执行 ' + name, connection, destructive);
}

export function toolReview(c: Destination, spec: ToolSpec, config?: Destination): Requirement {
  const { tool, options = {}, database, collection, input_file_id, timeout_seconds } = spec;
  const op = ['tool', tool, database, collection, options, input_file_id, timeout_seconds, config?.id, config?.runtime_revision ?? config?.updated_at];
  if (['mongostat', 'mongotop', 'bsondump'].includes(tool)) return review(c, op, '开始任务', 'direct');
  if (tool === 'mongofiles') {
    const action = String(options.action ?? 'list');
    if (['list','search','get','get_id','get_regex'].includes(action)) return review(c, op, '读取文件', 'direct');
    if (['put','put_id'].includes(action) && !options.replace) return review(c, op, '上传文件', 'click');
    return review(c, op, action.startsWith('delete') ? '删除文件' : '覆盖文件', ['文件名', action==='delete_id' ? undefined : options.filename], destructive);
  }
  if (tool === 'mongoexport' || (tool === 'mongodump' && options.backup_mode !== 'consistent'))
    return review(c, op, tool === 'mongodump' ? '开始备份' : '开始导出', 'click');
  return review(c, op, tool === 'mongodump' ? '开始一致性备份' : tool === 'mongoimport' ? '开始导入' : '开始恢复', ['连接名称', c.name], destructive);
}
export function jobReview(c: Destination, id: string, outcome?: {result: string; note: string}) {
  return outcome ? review(c, ['verify', id, outcome.result, outcome.note], '记录核对结果', 'click')
    : review(c, ['recover', id], '恢复现场', ['连接名称', c.name], destructive);
}
export function fileReview(c: Destination, db: string, bucket: string, filename: string, fileId?: unknown) {
  return review(c, ['gridfs',db,bucket,filename,fileId], fileId === undefined ? '上传文件' : '删除文件',
    fileId === undefined ? 'click' : ['文件名',filename], {danger:fileId !== undefined});
}

export function transactionReview(c: Destination, id: string, action: string) {
  return review(c, ['transaction',id,action], action === 'commit' ? '提交事务' : action === 'abort' ? '回滚事务' : '关闭上下文', 'click',
    {danger:action !== 'commit', detail:action === 'commit' ? '事务中的写入将提交到 MongoDB。' : '未提交的事务将回滚，关联游标将关闭。'});
}
