import { FailureAlert } from '../../shared/ui/FailureAlert';
import { useFailure } from '../../shared/workspace/useFailure';
import { useContext } from 'react';
import { blocked } from '../../../shared/permissions';
import { allUsersRule } from '../../../shared/principal-permissions';
import { usePermissions } from '../../shared/workspace/usePermissions';
import { AccessButton } from '../../shared/ui/AccessButton';
import { PrincipalConnection } from './principalAccess';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Collapse, Descriptions, Empty, Popover, Select, Space, Tag, Typography } from 'antd';
import ResourceNameInput from '../../shared/ui/ResourceNameInput';
import { JsonPreview } from '../../shared/ui/components';
import { usePageLeave } from '../../shared/workspace/activity';
import { pretty, redact } from '../../shared/api/json';
import { principalRead, readPrincipalList } from './principalApi';
import { objectValue, principalRows, roleKey, roleLabel, type PrincipalIdentity, type PrincipalPlan, type PrincipalRecord, type RoleRef } from './principalModel';
import { actionLabel } from './principalPrivileges';
import { GroupTags } from './GroupContext';
import { groupLabel } from './principalGroups';

export function RoleName({ role, compact = false, hideDatabase = false }: { role: RoleRef; compact?: boolean; hideDatabase?: boolean }) {
  const label = hideDatabase ? role.role : roleLabel(role);
  return compact ? <Typography.Text ellipsis={{ tooltip: { trigger: ['hover', 'focus', 'click'] } }}>{label}</Typography.Text> : label;
}

export function RoleTags({ roles, empty = '无直接角色' }: { roles: RoleRef[]; empty?: string }) {
  return roles.length ? <Space size={[4, 4]} wrap>{roles.map(role => <Tag key={roleKey(role)}><RoleName role={role} /></Tag>)}</Space> : <Typography.Text type="secondary">{empty}</Typography.Text>;
}

function MoreRoles({ roles, hidden, label }: { roles: RoleRef[]; hidden: number; label: string }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  usePageLeave(() => setOpen(false));
  useEffect(() => {
    if (!open) return;
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus({ preventScroll: true });
    }
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [open]);
  return <Popover trigger="click" open={open} onOpenChange={setOpen} destroyOnHidden
    title={label + '（' + roles.length + '）'}
    afterOpenChange={visible => { if (visible) list.current?.focus({ preventScroll: true }); }}
    content={<div ref={list} className="principal-role-list" role="region" aria-label={label} tabIndex={0}>
      <RoleTags roles={roles} />
    </div>}>
    <Button ref={button} className="principal-role-more" size="small" aria-expanded={open}
      aria-label={'另有 ' + hidden + ' 个，查看全部 ' + roles.length + ' 个' + label}>+{hidden}</Button>
  </Popover>;
}

export function RolePreview({ roles, label }: { roles: RoleRef[]; label: string }) {
  const row = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(2);
  useLayoutEffect(() => {
    const element = row.current;
    if (!element || roles.length < 2) return;
    // Reserve space for two readable tags and the count when more roles follow.
    const pairWidth = roles.length > 2 ? 300 : 250;
    const update = () => setLimit(element.clientWidth >= pairWidth ? 2 : 1);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [roles.length]);
  if (!roles.length) return <Typography.Text type="secondary">无{label}</Typography.Text>;
  return <div ref={row} className="principal-role-preview">
    {roles.slice(0, limit).map(role => <Tag key={roleKey(role)}><RoleName role={role} compact /></Tag>)}
    {roles.length > limit && <MoreRoles roles={roles} hidden={roles.length - limit} label={label} />}
  </div>;
}

export function DatabaseInput({ value, onChange, databases, label, disabled }: { value: string; onChange: (value: string) => void; databases: string[]; label: string; disabled?: boolean }) {
  return <ResourceNameInput label={label} value={value} onCommit={onChange} names={databases} disabled={disabled} placeholder="选择或输入数据库名称" />;
}
const roleDescriptions: Record<string, string> = { read: '读取数据库中的数据', readWrite: '读取和修改数据库中的数据', dbAdmin: '管理数据库结构与诊断', userAdmin: '管理此库用户及授权', dbOwner: '此数据库的综合管理权限', readAnyDatabase: '跨数据库读取', readWriteAnyDatabase: '跨数据库读写', userAdminAnyDatabase: '跨数据库管理账号与授权', dbAdminAnyDatabase: '跨数据库管理结构与诊断', clusterMonitor: '查看集群状态', clusterManager: '管理集群', clusterAdmin: '集群管理权限', backup: '备份所需权限', restore: '恢复所需权限', root: '全面管理权限' };
export function RolePicker({ connectionId, database, databases, value, onChange, choices, disabled = false }: { connectionId: string; database: string; databases: string[]; value: RoleRef[]; onChange: (roles: RoleRef[]) => void; choices?: RoleRef[]; disabled?: boolean }) {
  const [db, setDb] = useState(database), [rows, setRows] = useState<RoleRef[]>([]), [error, setError, feedback] = useFailure(), [loading, setLoading] = useState(false), [selected, setSelected] = useState<string>();
  const ticket = useRef(0);
  const connection=useContext(PrincipalConnection);
  const access=usePermissions(choices?undefined:connection,db);
  const restriction=connection && !choices ? blocked(access.operations.viewRole) : undefined;
  useEffect(() => {
    if (choices || disabled || restriction || !db.trim()) return;
    const id = ++ticket.current, controller = new AbortController();
    setLoading(true); setError(''); setRows([]); setSelected(undefined);
    // A database name is editable; avoid issuing requests on every keystroke.
    const timer = window.setTimeout(() => {
      void readPrincipalList(connectionId, { kind: 'roles', database: db }, controller.signal).then(result => {
        if (id === ticket.current) setRows(result.map(row => ({ db: row.db, role: row.role! })));
      }).catch(e => { if (id === ticket.current) setError(e); }).finally(() => { if (id === ticket.current) setLoading(false); });
    }, 250);
    return () => { clearTimeout(timer); ticket.current++; controller.abort(); };
  }, [connectionId, db, choices, disabled, restriction]);
  const options = (choices ?? rows).map(role => ({ value: roleKey(role), label: `${roleLabel(role)}${roleDescriptions[role.role] ? ' · ' + roleDescriptions[role.role] : ''}` }));
  return <div className="principal-role-picker">
    {choices ? <Select aria-label="选择要撤销的角色" mode="multiple" value={value.map(roleKey)} options={options} onChange={keys => onChange(choices.filter(role => keys.includes(roleKey(role))))} style={{ width: '100%' }} disabled={disabled} placeholder="仅选择本次需要撤销的直接角色" /> : <>
      <div className="principal-picker-row"><DatabaseInput label="待授权角色所属库" value={db} onChange={next => { if (next !== db) { setDb(next); setRows([]); setSelected(undefined); setError(''); setLoading(false); } }} databases={databases} disabled={disabled} /><Select aria-label="选择角色" showSearch optionFilterProp="label" value={selected} onChange={setSelected} options={options} loading={loading} disabled={disabled || !!restriction || loading} placeholder="选择角色，查看其所属库和用途" /><Button disabled={disabled || !!restriction || !selected || loading} onClick={() => { const row = rows.find(role => roleKey(role) === selected); if (row && !value.some(role => roleKey(role) === selected)) onChange([...value, row]); setSelected(undefined); }}>添加角色</Button></div>
      {restriction && <Alert type="info" showIcon message={restriction}/>}
      {error && <FailureAlert title="角色列表加载失败" error={error} feedback={feedback}/>}
      {!restriction && !error && !loading && db.trim() && !rows.length && <Typography.Text type="secondary">此库没有可读取的角色。</Typography.Text>}
      <Space size={[4, 6]} wrap>{value.map(role => <Tag key={roleKey(role)} closable={!disabled} onClose={() => onChange(value.filter(item => roleKey(item) !== roleKey(role)))}>{roleLabel(role)}</Tag>)}</Space>
      {!value.length && <Typography.Text type="secondary">尚未选择角色</Typography.Text>}
    </>}
  </div>;
}
export function resourceLabel(value: unknown): string {
  const resource = objectValue(value);
  if (resource.cluster === true) return '集群';
  if (resource.anyResource === true) return '全部资源（高级定义）';
  if (typeof resource.db === 'string' && typeof resource.collection === 'string') {
    if (!resource.db && !resource.collection) return '所有数据库的非系统集合（不含 local、config）';
    if (!resource.db) return `所有数据库中名为 ${resource.collection} 的集合`;
    return resource.collection ? `${resource.db} / ${resource.collection}` : `${resource.db} 数据库（非系统集合）`;
  }
  return '高级资源定义';
}
export function PrivilegeList({ value, empty = '无直接权限' }: { value: unknown; empty?: string }) {
  const rows = Array.isArray(value) ? value : [];
  return rows.length ? <div className="principal-privilege-list">{rows.map((item, index) => {
    const row = objectValue(item);
    return <div className="principal-privilege-item" key={index}><Typography.Text strong>{resourceLabel(row.resource)}</Typography.Text><div><Space size={[4, 4]} wrap>{(Array.isArray(row.actions) ? row.actions : []).map(action => <Tag key={String(action)}>{actionLabel(String(action))}</Tag>)}</Space></div></div>;
  })}</div> : <Typography.Text type="secondary">{empty}</Typography.Text>;
}
export function PrincipalDetails({ row, target }: { row: PrincipalRecord; target: PrincipalIdentity }) {
  const [related, setRelated] = useState<PrincipalRecord[]>(), [error, setError, feedback] = useFailure(), [loading, setLoading] = useState(false);
  const alive = useRef(true);
  const connection=useContext(PrincipalConnection);
  const relatedAccess=usePermissions(target.kind==='roles'?connection:undefined,target.database).check(allUsersRule);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  async function loadRelated() {
    setLoading(true); setError('');
    try {
      const result = await principalRead(target.connectionId, 'admin', { usersInfo: { forAllDBs: true }, showCredentials: false, showCustomData: false, filter: { roles: { $elemMatch: { db: target.database, role: target.name } } } });
      if (alive.current) setRelated(principalRows(result, 'users'));
    } catch (e) { if (alive.current) setError(e); }
    finally { if (alive.current) setLoading(false); }
  }
  const inherited = Array.isArray(row.inheritedRoles) ? row.inheritedRoles as RoleRef[] : [];
  const direct = new Set(row.roles.map(roleKey));
  return <Space direction="vertical" size="large" style={{ width: '100%' }}>
    <Descriptions column={1} bordered size="small" items={[{ key: 'name', label: target.kind === 'users' ? '用户名' : '角色名', children: target.name }, { key: 'db', label: target.kind === 'users' ? '账号所属库（认证库）' : '角色所属库', children: target.database }, ...(target.kind === 'roles' ? [{ key: 'type', label: '角色类型', children: row.isBuiltin ? 'MongoDB 内置角色' : '自定义角色' }] : [])]} />
    {target.kind === 'users' && <section><Typography.Title level={5}>用途归属</Typography.Title><GroupTags row={row} /></section>}
    <section><Typography.Title level={5}>{target.kind === 'users' ? '直接授权' : '直接继承的角色'}</Typography.Title><RoleTags roles={row.roles} empty={target.kind === 'users' ? '无直接授权' : '未直接继承其他角色'} /></section>
    <section><Typography.Title level={5}>通过继承获得的角色</Typography.Title>{row.inheritedRoles === undefined ? <Typography.Text type="secondary">服务器未返回继承信息。</Typography.Text> : <RoleTags roles={inherited.filter(role => !direct.has(roleKey(role)))} empty="无额外继承角色" />}</section>
    {target.kind === 'roles' && <section><Typography.Title level={5}>直接定义的权限</Typography.Title><PrivilegeList value={row.privileges} /></section>}
    <section><Typography.Title level={5}>可读取的有效权限</Typography.Title><Typography.Paragraph type="secondary">包含直接授权和角色继承，撤销一条直接角色后，同一权限仍可能通过其他角色获得。</Typography.Paragraph>{row.inheritedPrivileges === undefined ? <Typography.Text type="secondary">服务器未返回有效权限。</Typography.Text> : <PrivilegeList value={row.inheritedPrivileges} empty="无有效权限" />}</section>
    {target.kind === 'roles' && <section><Typography.Title level={5}>直接关联用户</Typography.Title><Typography.Paragraph type="secondary">只查询当前连接内直接持有此角色的用户；间接继承影响不计入此列表。读取失败时无法判断关联范围。</Typography.Paragraph><AccessButton decision={relatedAccess} loading={loading} onClick={() => void loadRelated()}>查询直接关联用户</AccessButton>{error && <FailureAlert title="关联用户加载失败" error={error} feedback={feedback}/>}{related && <div className="section-actions">{related.length ? related.map(user => <Tag key={JSON.stringify([user.db, user.user])}>{user.db} / {user.user}</Tag>) : <Typography.Text type="secondary">本次成功查询未返回直接关联用户。</Typography.Text>}</div>}</section>}
    <Collapse items={[{ key: 'raw', label: '查看原始信息', children: <JsonPreview label="原始信息" value={pretty(redact(row))} /> }]} />
  </Space>;
}
export function PrincipalChanges({ plan }: { plan: PrincipalPlan }) {
  const roleChanges = plan.changes.filter(change => ['直接角色', '继承角色', '初始角色'].includes(change.label));
  return <Space direction="vertical" size="middle" style={{ width: '100%' }}>
    {plan.noChange && <Alert type="info" showIcon message="目标已满足要求，无需执行变更。" />}
    {roleChanges.map(change => {
      const before = change.before as RoleRef[], after = change.after as RoleRef[];
      const oldKeys = new Set(before.map(roleKey)), newKeys = new Set(after.map(roleKey));
      return <Card size="small" key={change.label} title={change.label}><Descriptions column={1} size="small" items={[{ key: 'keep', label: '保留', children: <RoleTags roles={before.filter(role => newKeys.has(roleKey(role)))} empty="无" /> }, { key: 'add', label: '增加', children: <RoleTags roles={after.filter(role => !oldKeys.has(roleKey(role)))} empty="无" /> }, { key: 'remove', label: '撤销', children: <RoleTags roles={before.filter(role => !newKeys.has(roleKey(role)))} empty="无" /> }, { key: 'after', label: '变更后', children: <RoleTags roles={after} empty="无直接角色" /> }]} /></Card>;
    })}
    {plan.groupPlan?.groups.map(group => <Card size="small" key={roleKey(group)} title={'初始用途分组 · ' + groupLabel(group)}><RoleTags roles={group.roles} empty="未关联其他角色" /><PrivilegeList value={group.effective_privileges} empty="仅用于用途分类，不提供数据库权限" /></Card>)}
    {plan.changes.filter(change => !roleChanges.includes(change)).map(change => <Card size="small" key={change.label} title={change.label}>{change.label === '直接权限' ? <><Typography.Paragraph>变更前</Typography.Paragraph><PrivilegeList value={change.before} /><Typography.Paragraph className="section-actions">变更后</Typography.Paragraph><PrivilegeList value={change.after} /></> : <Descriptions column={1} size="small" items={[{ key: 'before', label: '变更前', children: typeof change.before === 'string' ? change.before : <JsonPreview label={change.label} value={pretty(redact(change.before ?? '未设置'))} /> }, { key: 'after', label: '变更后', children: typeof change.after === 'string' ? change.after : <JsonPreview label={change.label} value={pretty(redact(change.after))} /> }]} />}</Card>)}
    {!plan.changes.length && <Empty description="没有需要提交的更改" image={Empty.PRESENTED_IMAGE_SIMPLE} />}
    <Collapse items={[{ key: 'command', label: '查看原生命令（敏感字段已隐藏）', children: <JsonPreview label="原生命令" value={pretty(redact(plan.command))} /> }]} />
  </Space>;
}
