import { ConnectionTarget } from '../../shared/ui/ConnectionTarget';
import { FailureAlert, ReadFailure } from '../../shared/ui/FailureAlert';
import { useFailure } from '../../shared/workspace/useFailure';
import { blocked, relatedTargets } from '../../../shared/permissions';
import { usePermissions } from '../../shared/workspace/usePermissions';
import { AccessButton } from '../../shared/ui/AccessButton';
import { allUsersRule, principalRule } from '../../../shared/principal-permissions';
import { groupPlanVersion, roleCategories, roleKey, roleRef } from '../../../shared/role-groups';
import { GroupChangeSelect } from './GroupContext';
import { useMembership } from './useMembership';
import { groupAccess } from './principalAccess';
import { usePendingEdit,usePendingReview } from '../../shared/workspace/pendingEdits';
import { Alert,Button,Card,Collapse,Descriptions,Empty,Form,Input,Select,Space,Table,Tag,Tooltip,Typography } from 'antd';
import { SideDrawer, useAppConfirm } from '../../shared/ui/overlays';
import { useEffect,useRef,useState } from 'react';
import { ApiError,api,connectionPath,post } from '../../shared/api/api';
import { TargetInput } from '../../shared/ui/TargetInput';
import { matches, responseFor } from '../../../shared/confirmation';

import { parseJson } from '../../shared/api/json';
import type { Connection } from '../../shared/types';
import { usePageActive,usePageActivity,usePageLeave } from '../../shared/workspace/activity';
import { useDraftState } from '../../shared/workspace/draftState';
import { useRemote } from '../../shared/workspace/useRemote';
import { targetKey,type AccountIndex,type MembershipEdit,activeGroupJob,groupDeleteRestriction,groupName,groupLabel,groupSelector,groupStateLabels,groupWriteRestriction,type GroupChangePlan,type GroupJob,type GroupJobItem,type GroupJobSummary,type GroupTarget,type PrincipalGroup } from './principalGroups';
import { roleLabel,validatePrivileges,type RoleRef } from './principalModel';
import { DatabaseInput,PrivilegeList,RolePicker,RoleTags } from './PrincipalViews';
import PrivilegeEditor from './PrivilegeEditor';

export interface MembershipRequest { targets: GroupTarget[]; accounts?: AccountIndex }
interface Editor extends MembershipEdit {
  action: 'create' | 'update' | 'delete' | 'members'; group?: PrincipalGroup;
  db: string; role: string; name: string; description: string; roles: RoleRef[]; privileges: string;
}
const newEditor = (action: Editor['action'], db: string, group?: PrincipalGroup): Editor => ({
  action, group, db: group?.db ?? db, role: group?.role ?? '',
  name: group?.display_name ?? '', description: group?.description ?? '',
  roles: [], privileges: '[]', targets: [], add: [], remove: [],
});

function GroupPlanView({ plan }: { plan: GroupChangePlan }) {
  if (plan.action === 'members') return <>
    {plan.items.some(i => i.elevated) && <Alert type="warning" showIcon message="以下账号将新增管理权限"
      description={plan.items.filter(i => i.elevated).map(i => i.database + ' / ' + i.user).join('、')} />}
    <Alert type="info" showIcon message={`将核对 ${plan.items.length} 个账号的直接授权`}
      description="只变更指定角色。间接继承的权限可能仍然有效。" />
    <Table<GroupJobItem> className="section-actions" rowKey={row => JSON.stringify([row.database, row.user])}
      dataSource={plan.items} pagination={{ pageSize: 8, showSizeChanger: false }} scroll={{ x: 600 }} columns={[
        { title: '账号（认证库）', render: (_, row) => <>{row.user}<div className="muted">{row.database}</div></> },
        { title: '本次变更', render: (_, row) => row.permission_change ? <Space direction="vertical">
          {!!row.grant?.length && <div>授予 <RoleTags roles={row.grant} /></div>}
          {!!row.revoke?.length && <div>撤销 <RoleTags roles={row.revoke} /></div>}
        </Space> : '已符合预期，无需写入' },
        { title: '变更后直接角色', render: (_, row) => <RoleTags roles={row.after ?? []} /> },
      ]} />
    <Collapse className="section-actions" defaultActiveKey={plan.groups.length === 1 ? [roleKey(plan.groups[0])] : []}
      items={plan.groups.map(group => ({
        key: roleKey(group), label: groupLabel(group) + ' · 有效权限',
        children: <><RoleTags roles={group.roles} empty="未继承其他角色" />
          {group.permissions_complete ? <PrivilegeList value={group.effective_privileges} empty="无授权" /> : '权限信息不足'}</>,
      }))} />
  </>;
  const group = plan.group!;
  return <Space direction="vertical" size="middle" style={{ width: '100%' }}>
    <Descriptions column={1} bordered size="small" items={[
      { key: 'role', label: 'MongoDB 角色', children: <Typography.Text copyable>{roleLabel(group)}</Typography.Text> },
      { key: 'name', label: '本地显示名称', children: group.display_name || '使用角色名称' },
      { key: 'description', label: '用途说明', children: group.description || '未填写' },
    ]} />
    {plan.action === 'delete' ? <Alert type="warning" showIcon message="将删除 MongoDB 中的角色及本地说明"
      description="执行前会再次核对直接成员及角色引用。不会删除账号。" /> :
      <Card size="small" title="角色授权">
        <RoleTags roles={plan.roles ?? []} empty="未继承其他角色" />
        <PrivilegeList value={plan.privileges} empty="未配置直接权限" />
        {!!plan.roles?.length && <><Typography.Title level={5}>包含继承的有效权限</Typography.Title>
          <PrivilegeList value={plan.effective_privileges} empty="无授权" /></>}
      </Card>}
  </Space>;
}

export default function PrincipalGroupManager({ groupDb, onGroupDb, onRole, inventoryReason, connection, databases, groups, visible, request, onRequestHandled, onChanged, loading, error, feedback, onReviewOpen, inspectRequest, onInspectHandled }: {
  groupDb: string; onGroupDb: (db: string) => void; onRole: (ref: RoleRef) => void;
  inventoryReason?: string;
  onReviewOpen: () => void;
  connection: Connection; databases: string[]; groups: PrincipalGroup[]; visible: boolean;
  request?: MembershipRequest; onRequestHandled: () => void; onChanged: () => void; loading: boolean; error: string; feedback?: import('../../shared/api/feedback').Feedback;
  inspectRequest?: string; onInspectHandled: () => void;
}) {
  const confirmDialog = useAppConfirm(), active = usePageActive(), activity = usePageActivity();
  const path = connectionPath(connection.id) + '/principal-groups';
  const writeRestriction = inventoryReason || groupWriteRestriction(connection, loading, error);
  const canWrite = !writeRestriction;
  const jobs = useRemote<{ jobs: GroupJobSummary[] }>(path + '/jobs', 0, { active: active && visible && connection.role === 'admin' });
  const [editor, setEditor] = useState<Editor>(), [plan, setPlan] = useState<GroupChangePlan>(), [job, setJob] = useState<GroupJob>();
  const groupPermissions = usePermissions(connection, groupDb, '', '', [{ database: 'admin', collection: '' }]);
  const membershipReason = blocked(groupPermissions.check(allUsersRule));
  const create = groupPermissions.check(groupAccess('create', groupDb));
  const [detailsKey, setDetailsKey] = useState<string>();
  const details = groups.find(group => groupSelector(group) === detailsKey);
  const memberEdit = active && !plan && editor?.action === 'members' ? editor : undefined;
  const membership = useMembership(connection, memberEdit, loading, membershipReason);
  const [selectionHint, setSelectionHint] = useState('');
  const [busy, setBusy] = useState(false), [problem, setProblem, problemFeedback, reviewHint] = useFailure(), [confirmation, setConfirmation] = useState('');
  const [savedEditor,saveEditor,clearSavedEditor,clearPrivateEditor,editorField]=useDraftState<Editor|undefined>('group-editor',undefined,{jsonPaths:['privileges']});
  const editPending=usePendingEdit({key:'group-editor',label:'用途分组编辑'+(savedEditor?.name?' · '+savedEditor.name:''),fields:[editorField],database:savedEditor?.db ?? groupDb,collection:'',locator:{kind:'group'}});
  usePendingReview(group=>{if(group.locator.kind!=='group'||!savedEditor||!canWrite)return false;onReviewOpen();resume();return true;});
  const submission=useRef<{id:string;receipt:ReturnType<typeof editPending.capture>}>();
  const sequence = useRef(0), alive = useRef(true), pending = useRef(false), discard = useRef<ReturnType<typeof confirmDialog>>();
  const previousJobs = useRef(new Map<string, string>());
  const drawerTop = useRef<HTMLDivElement>(null);
  const editorTicket = sequence.current;
  const changed = useRef(onChanged); changed.current = onChanged;
  function present(ticket: number) { return alive.current && sequence.current === ticket && (!activity || activity.alive && activity.active); }
  function clear(discardDraft = true) {
    if (discardDraft) clearSavedEditor();
    sequence.current++;
    setEditor(undefined); setPlan(undefined); setJob(undefined);
    setProblem(''); setConfirmation(''); membership.reset(); setSelectionHint('');
  }
  function resume() {
    clear(false);
    setEditor(savedEditor);
  }
  function refreshMembership() {
    membership.reset();
    changed.current();
  }
  useEffect(() => { alive.current = true; return () => { alive.current = false; sequence.current++; discard.current?.destroy(); }; }, []);
  usePageLeave(() => { discard.current?.destroy();clearPrivateEditor(); clear(false); setDetailsKey(undefined); });
  useEffect(() => { if (plan || problem) drawerTop.current?.closest('.ant-drawer-body')?.scrollTo({ top: 0 }); }, [plan, problem]);
  function open(next: Editor, accounts?: AccountIndex) {
    if (busy) return;
    const show = () => {
      setDetailsKey(undefined);
      clear(false);
      if (accounts) membership.reset(accounts);
      clearSavedEditor(next);
      setEditor(next);
    };
    if (savedEditor && editorField.changed) discard.current = confirmDialog({ title: '放弃未提交的分组更改？', content: '数据库不会发生变更。', okText: '放弃更改', cancelText: '继续编辑', onOk: show });
    else show();
  }
  useEffect(() => { if (inspectRequest) { setDetailsKey(inspectRequest); onInspectHandled(); } }, [inspectRequest]);
  useEffect(() => {
    if (!request) return;
    open({ ...newEditor('members', groupDb), targets: request.targets, fixedTargets: true }, request.accounts);
    onRequestHandled();
  }, [request]);
  useEffect(() => {
    if (!membership.adjusted || !membership.choices || busy || !memberEdit || !present(editorTicket)) return;
    const next = { ...memberEdit, add: membership.choices.add.value, remove: membership.choices.remove.value };
    saveEditor(next);
    setEditor(next);
    setSelectionHint(previous => previous || '已取消不再适用的分组选择，请核对。');
  }, [membership.adjusted, membership.choices, busy, memberEdit]);
  useEffect(() => {
    if (!job || !activeGroupJob(job) || !active) return;
    const ticket = sequence.current, controller = new AbortController();
    const receipt=submission.current?.id===job.id?submission.current.receipt:undefined;
    const timer = window.setTimeout(() => {
      void api<GroupJob>(path + '/jobs/' + job.id, { signal: controller.signal }).then(next => {
      if(next.state==='verified')receipt?.accept();else if(!activeGroupJob(next)&&next.state!=='failed')receipt?.review();
      if (present(ticket)) { setJob(next); if (!activeGroupJob(next)) { changed.current(); jobs.reload(); } }
      }).catch(e => { if (present(ticket)) setProblem(e); });
    }, 1000);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [job, active, path]);
  useEffect(() => {
    if (!visible || !active || !jobs.data?.jobs.some(activeGroupJob)) return;
    const timer = window.setTimeout(jobs.reload, 2000);
    return () => clearTimeout(timer);
  }, [visible, active, jobs.data, jobs.reload]);
  useEffect(() => {
    if (!jobs.data) return;
    if (jobs.data.jobs.some(row => activeGroupJob({ state: previousJobs.current.get(row.id) ?? '' }) && !activeGroupJob(row))) changed.current();
    previousJobs.current = new Map(jobs.data.jobs.map(row => [row.id, row.state]));
  }, [jobs.data]);
  function close() {
    if (busy) return;
    if (editor && editorField.changed) discard.current = confirmDialog({ title: '放弃未提交的分组更改？', content: '数据库不会发生变更。', okText: '放弃更改', cancelText: '继续编辑', onOk: clear });
    else clear(!job||job.state==='verified');
  }
  function update(patch: Partial<Editor>) { if (editor && present(editorTicket)) { setSelectionHint(''); saveEditor({...editor,...patch}); setEditor(current => current ? { ...current, ...patch } : current); setProblem(''); } }
  async function preview() {
    if (!editor || pending.current || editorReason || (editor.action === 'members' && !membership.canPreview)) return;
    const ticket = sequence.current; pending.current = true; setBusy(true); setProblem('');
    try {
      if (editor.action !== 'members' && (!editor.db.trim() || !editor.role.trim())) throw new Error('请填写角色所属库和真实角色名称。');
      const group = { db: editor.db, role: editor.role };
      const payload = editor.action === 'members'
        ? { action: editor.action, targets: editor.targets, add: editor.add, remove: editor.remove }
        : editor.action === 'delete' ? { action: editor.action, group, description_revision: editor.group?.revision }
        : { action: editor.action, group, description_revision: editor.group?.revision, display_name: editor.name, description: editor.description,
            ...(editor.action === 'create' ? { roles: editor.roles, privileges: validatePrivileges(parseJson(editor.privileges, '直接权限'), editor.db) } : {}) };
      const next = await post<GroupChangePlan>(path + '/plans', payload);
      if (!present(ticket)) return;
      setConfirmation('');
      if (next.action === 'members' && !next.items.some(item => item.permission_change)) {
        refreshMembership();
        setSelectionHint('账号的直接授权已符合预期，无需提交。');
        return;
      }
      if (next.requirement.level === 'direct') await submit(next, '', ticket);
      else {
        if (next.action === 'members') membership.reset();
        setPlan(next);
      }
    } catch (e) {
      if (!present(ticket)) return;
      if (editor.action === 'members' && e instanceof ApiError && e.status === 409) refreshMembership();
      setProblem(e);
    }
    finally { pending.current = false; if (alive.current) setBusy(false); }
  }
  async function execute() {
    if (!plan || pending.current || editorReason || !matches(plan.requirement,responseFor(plan.requirement,confirmation))) return;
    const ticket = sequence.current; pending.current = true; setBusy(true); setProblem('');
    try { await submit(plan, confirmation, ticket); }
    finally { pending.current = false; if (alive.current) setBusy(false); }
  }
  async function submit(plan: GroupChangePlan, text: string, ticket: number) {
    const submitted=editPending.capture();
    try {
      const next = await post<GroupJob>(path + '/plans/' + plan.id + '/execute', { confirmation: responseFor(plan.requirement, text) });
      submission.current={id:next.id,receipt:submitted};
      if(next.state==='verified')submitted.accept();else if(!activeGroupJob(next)&&next.state!=='failed')submitted.review();
      if (present(ticket)) {
        if (plan.action === 'create' && plan.group) onGroupDb(plan.group.db);
        setJob(next); setPlan(undefined); setEditor(undefined); setConfirmation(''); jobs.reload(); if (!activeGroupJob(next)) changed.current(); }
    } catch (e) {
      const uncertain = !(e instanceof ApiError) || e.status >= 500;
      if (uncertain) submitted.review();
      if (present(ticket)) {
        setConfirmation('');
        if (!uncertain && e.status === 409) {
          setPlan(undefined);
          if (plan.action === 'members') refreshMembership();
        }
        setProblem(e,uncertain ? '请先核对分组任务记录，勿重复提交。' : undefined);
      }
    }
  }
  async function jobAction(action: 'recheck' | 'cancel' | 'refresh') {
    if (!job || pending.current) return;
    const receipt=submission.current?.id===job.id?submission.current.receipt:undefined;
    const ticket = sequence.current; pending.current = true; setBusy(true); setProblem('');
    try {
      const next = action === 'refresh' ? await api<GroupJob>(path + '/jobs/' + job.id) : await post<GroupJob>(path + '/jobs/' + job.id + '/' + action, {});
      if(next.state==='verified')receipt?.accept();else if(!activeGroupJob(next)&&next.state!=='failed')receipt?.review();
      if (present(ticket)) { setJob(next); jobs.reload(); changed.current(); }
    } catch (e) { if (present(ticket)) setProblem(e); }
    finally { pending.current = false; if (alive.current) setBusy(false); }
  }
  async function showJob(row: GroupJobSummary) {
    clear(); const ticket = sequence.current; setBusy(true);
    setJob({ ...row, state: 'loading', items: [], plan: { id: '', action: row.action, groups: [], items: [] } });
    try { const next = await api<GroupJob>(path + '/jobs/' + row.id); if (present(ticket)) setJob(next); }
    catch (e) { if (present(ticket)) setProblem(e); }
    finally { if (alive.current) setBusy(false); }
  }

  const jobRows = jobs.data?.jobs ?? [];
  const savingGroup = editor?.action === 'create' || editor?.action === 'update';
  const editorDb = editor?.action === 'members' ? groupDb : editor?.db ?? groupDb;
  function changeRule() {
    if (!editor) return groupAccess('update', groupDb);
    if (editor.action === 'create') {
      let privileges: unknown = [];
      try { privileges = parseJson(editor.privileges); } catch { /* Validated before preview. */ }
      return groupAccess('create', editor.db, { command: { createRole: editor.role, roles: editor.roles, privileges } });
    }
    if (editor.action !== 'members') return groupAccess(editor.action, editor.db);
    const rule = groupAccess('members', groupDb, {
      users: editor.targets.map(t => t.database), add: editor.add, remove: editor.remove,
    });
    // Mixed deltas use updateUser only where both operations actually apply.
    for (const item of plan?.items ?? []) {
      if (!item.grant?.length || !item.revoke?.length) continue;
      rule.needs!.push(...principalRule(item.database!, { updateUser: item.user, roles: item.after }).needs ?? []);
    }
    return rule;
  }
  const editorRule = changeRule();
  const editorAccess = usePermissions(editor ? connection : undefined, editorDb, '', '',
    relatedTargets({ database: editorDb, collection: '' }, editorRule));
  const editorReason = (editor?.action === 'members' && (writeRestriction || (!editor.fixedTargets && membershipReason))) || blocked(editorAccess.check(editorRule)) || undefined;
  const previewLabel = editor?.action === 'update' ? '保存本地说明' : '预览变更';
  const saveLabel = plan?.requirement.action;
  const savedLabel = job?.plan.action === 'create' ? '分组已创建' : job?.plan.action === 'update' ? '本地说明已保存' : '核对一致';
  function groupActions(group: PrincipalGroup, size: 'small' | 'middle') {
    const reason = writeRestriction || groupDeleteRestriction(group) ||
      blocked(groupPermissions.check(groupAccess('delete', group.db)));
    const deleteButton = <Button size={size} danger disabled={!!reason} onClick={() => open(newEditor('delete', group.db, group))}>删除空组</Button>;
    const target = roleRef(group);
    return <>
      <AccessButton decision={groupPermissions.check(groupAccess('update', group.db))} size={size} disabled={!canWrite}
        onClick={() => open(newEditor('update', group.db, group))}>编辑说明</AccessButton>
      <AccessButton decision={groupPermissions.check(groupAccess('members', group.db, { add: [target] }))}
        reason={membershipReason || (!group.permissions_complete ? '未取得有效权限，无法加入。' : undefined)}
        size={size} disabled={!canWrite || !group.permissions_complete}
        onClick={() => open({ ...newEditor('members', group.db, group), add: [target] })}>添加成员</AccessButton>
      <AccessButton decision={groupPermissions.check(groupAccess('members', group.db, { remove: [target] }))}
        reason={membershipReason || (group.member_count === null ? '无法核对分组归属，请刷新后重试' : !group.members.length ? '该分组暂无直接成员' : undefined)}
        size={size} disabled={!canWrite || !group.members.length}
        onClick={() => open({ ...newEditor('members', group.db, group), remove: [target] })}>移出成员</AccessButton>
      {reason ? <Tooltip title={reason} trigger={['hover', 'focus']} mouseEnterDelay={0.5} fresh>
        <span className="principal-group-delete-hint" tabIndex={0} role="group" aria-label="删除空组" aria-disabled="true">{deleteButton}</span>
      </Tooltip> : deleteButton}
    </>;
  }

  const accountChoices = membership.candidates;
  const hasAccounts = !!accountChoices?.options.length;
  const accountHint = membership.needsRead ? '正在加载账号…' : accountChoices?.empty ?? '无法核对分组归属，请刷新后重试';
  const indirect = details?.inherited_roles.filter(r => !details.roles.some(d => roleKey(d) === roleKey(r))) ?? [];
  return <>
    {visible&&savedEditor&&editorField.changed&&!editor&&<Alert className="section-actions" type="info" message="有未提交的分组编辑" action={<Space><Button onClick={resume}>继续编辑</Button><Button onClick={()=>clearSavedEditor()}>清空草稿</Button></Space>}/>}
    {visible && <>
      <Space wrap className="section-actions">
        <div className="principal-group-scope"><span>所属数据库</span>
          <DatabaseInput label="分组所属库" databases={databases} value={groupDb} onChange={onGroupDb} />
        </div>
        <AccessButton decision={create} type="primary" disabled={!canWrite} onClick={() => open(newEditor('create', groupDb))}>创建分组</AccessButton>
        <AccessButton reason={inventoryReason} loading={loading} onClick={() => { onChanged(); jobs.reload(); }}>刷新分组</AccessButton>
      </Space>
      {inventoryReason && <Alert type="info" showIcon message={inventoryReason}/>}
      {error && <FailureAlert title="分组列表加载失败" error={error} feedback={feedback}>未取得完整分组信息，不能据此判断成员为空。</FailureAlert>}
      {groups.some(g => g.member_count === null || !g.references_complete) &&
        <Alert showIcon type="warning" message="部分成员或角色引用无法核对。删除前需要查看全部账号和相关角色的权限。" />}
      <Card><Table<PrincipalGroup> rowKey={groupSelector} tableLayout="fixed" dataSource={groups}
        loading={loading && !groups.length} aria-busy={loading} scroll={{ x: 980 }}
        pagination={{ pageSize: 10, showSizeChanger: false }}
        locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={inventoryReason ? '未读取分组' : error ? '分组读取失败' : '此库没有自定义角色'} /> }}
        columns={[
          { title: '用途分组', render: (_, group) => <>
            <div className="principal-group-heading">
              <Button type="link" onClick={() => setDetailsKey(groupSelector(group))}>{groupName(group)}</Button>
            </div>
            {group.description && <div className="principal-group-description">{group.description}</div>}
            {group.display_name && <div className="muted principal-name">{roleLabel(group)}</div>}
          </> },
          { title: '直接成员', width: 100, render: (_, group) => group.member_count ?? '无法核对' },
          { title: '有效权限', render: (_, group) => <Space wrap size={[4, 4]}>
            {roleCategories(group).map(label => <Tag key={label}>{label}</Tag>)}
          </Space> },
        { title: '操作', width: 350, render: (_, group) => <Space wrap size={4}>{groupActions(group, 'small')}</Space> },
      ]} /></Card>
      <Card className="section-card" title="分组操作记录"><ReadFailure query={jobs} title="分组操作记录加载失败"/><Table<GroupJobSummary> rowKey="id" dataSource={jobRows} loading={jobs.loading} size="small" pagination={{ pageSize: 5, showSizeChanger: false }} scroll={{ x: 500 }} columns={[
        { title: '操作', render: (_, row) => ({ create: '创建分组', update: '编辑分组', delete: '删除空组', members: '调整用途归属', create_user: '创建账号与初始分组' }[row.action] ?? '历史操作') },
        { title: '时间', render: (_, row) => new Date(row.created_at * 1000).toLocaleString() },
        { title: '状态', render: (_, row) => groupStateLabels[row.state] ?? row.state },
        { title: '结果', render: (_, row) => <Button size="small" disabled={busy} onClick={() => void showJob(row)}>查看结果</Button> },
      ]} /></Card>
    </>}
    <SideDrawer rootClassName="group-drawer" title={job ? '分组操作结果' : plan ? savingGroup ? saveLabel : '预览分组变更' : editor?.action === 'members' ? '调整用途分组' : editor?.action === 'create' ? '创建用途分组' : editor?.action === 'delete' ? '删除空分组' : '编辑本地说明'} width="min(900px, 100vw)" open={!!editor || !!job} onClose={close} destroyOnClose closable={!busy} maskClosable={!busy} keyboard={!busy} footer={<Space wrap><Button disabled={busy} onClick={close}>关闭</Button>{editor && !plan && <AccessButton reason={editorReason} type="primary" disabled={!!memberEdit && !membership.canPreview} loading={busy} onClick={() => void preview()}>{previewLabel}</AccessButton>}{plan && <><Button disabled={busy} onClick={() => { setPlan(undefined); setConfirmation(''); setProblem(''); }}>返回修改</Button><AccessButton reason={editorReason} type="primary" danger={plan.action === 'delete'} disabled={!matches(plan.requirement,responseFor(plan.requirement,confirmation))} loading={busy} onClick={() => void execute()}>{saveLabel}</AccessButton></>}</Space>}>
      <div ref={drawerTop} />
      <ConnectionTarget connection={connection}/>
      {problem && <FailureAlert title={reviewHint?'分组操作结果待核对':'分组操作未完成'} error={problem} feedback={problemFeedback} reviewHint={reviewHint}/>}
      {editor && editorReason && <Alert type="warning" showIcon message={editorReason}
        action={memberEdit && error ? <Button size="small" onClick={refreshMembership}>重新加载</Button> : undefined} />}
      {editor && !plan && <Form layout="vertical" disabled={busy}>
        {editor.action === 'members' ? <>
          {membership.error && <Alert className="group-change-notice" type="warning" showIcon message={membership.error}
            action={<Button size="small" onClick={refreshMembership}>重新加载</Button>} />}
          {selectionHint && <Alert className="group-change-notice" type="info" showIcon message={selectionHint} />}
          <Form.Item label="选择账号（认证库 / 用户名）" required={!editor.fixedTargets}
            extra={!editor.fixedTargets && !hasAccounts && editor.targets.length ? accountHint : undefined}>
            {editor.fixedTargets ? <Space wrap>{editor.targets.map(t => <Tag key={targetKey(t)}>{t.database} / {t.user}</Tag>)}</Space> :
              <Select aria-label="分组成员账号" mode="multiple" labelInValue optionFilterProp="label"
                showSearch={hasAccounts} open={hasAccounts ? undefined : false} loading={membership.needsRead}
                disabled={busy || (!hasAccounts && !editor.targets.length)}
                value={editor.targets.map(t => ({ value: targetKey(t), label: t.database + ' / ' + t.user }))}
                options={accountChoices?.options.map(t => ({ value: targetKey(t), label: t.database + ' / ' + t.user }))}
                onChange={items => update({ targets: items.map(({ value }) => {
                  const [database, user] = JSON.parse(value);
                  return { database, user };
                }) })}
                placeholder={hasAccounts ? '可选择不同认证库中的账号' : accountHint} notFoundContent="未找到匹配的账号" />}
          </Form.Item>
          <Form.Item label="角色所属库">
            <DatabaseInput databases={databases} label="成员调整角色所属库" value={groupDb} disabled={busy} onChange={onGroupDb} />
          </Form.Item>
          <GroupChangeSelect action="加入" choices={membership.choices?.add} value={editor.add}
            status={membership.status} accountCount={editor.targets.length} busy={busy} onChange={add => update({ add })} />
          <GroupChangeSelect action="移出" choices={membership.choices?.remove} value={editor.remove}
            status={membership.status} accountCount={editor.targets.length} busy={busy} onChange={remove => update({ remove })} />
        </> : editor.action === 'delete' ? <Alert type="warning" showIcon
          message={'删除空分组「' + groupLabel(editor.group!) + '」'} description="将移除对应的 MongoDB 角色。请预览后确认。" /> : <>
          {editor.action === 'create' ? <div className="principal-group-select">
            <Form.Item label="所属数据库" required>
              <DatabaseInput databases={databases} label="分组角色所属数据库" value={editor.db} disabled={busy} onChange={db => update({ db })} />
            </Form.Item>
            <Form.Item label="角色名称" required>
              <Input aria-label="角色名称" value={editor.role} onChange={e => update({ role: e.target.value })} placeholder="例如 literature_reader" />
            </Form.Item>
          </div> : <Form.Item label="MongoDB 角色"><Typography.Text copyable>{roleLabel(editor.group!)}</Typography.Text></Form.Item>}
          <Form.Item label="显示名称" extra="显示名称与用途说明仅保存在本地。">
            <Input aria-label="分组显示名称" maxLength={100} value={editor.name} onChange={e => update({ name: e.target.value })} placeholder={editor.role || '默认使用角色名称'} />
          </Form.Item>
          <Form.Item label="用途说明">
            <Input.TextArea aria-label="分组用途说明" maxLength={1000} value={editor.description} rows={2} onChange={e => update({ description: e.target.value })} />
          </Form.Item>
          {editor.action === 'create' && <Card size="small" title="角色授权" className="section-actions">
            <Form.Item label="继承角色">
              <RolePicker key={editor.db} connectionId={connection.id} database={editor.db} databases={databases}
                value={editor.roles} onChange={roles => update({ roles })} disabled={busy} />
            </Form.Item>
            <PrivilegeEditor key={'privileges-' + editor.db} value={editor.privileges} onChange={privileges => update({ privileges })}
              database={editor.db} databases={databases} disabled={busy} inheritanceHint="可继承已有角色，也可以配置自定义权限。" />
          </Card>}
        </>}
      </Form>}
      {plan && <><GroupPlanView plan={plan} /><TargetInput key={plan.id} rule={plan.requirement} value={confirmation} onChange={setConfirmation} disabled={busy}/></>}
      {job && <>
        {job.error && <Alert type="error" showIcon message={job.error} />}
        <Alert type={job.state === 'verified' ? 'success' : activeGroupJob(job) ? 'info' : 'warning'} showIcon message={job.state === 'verified' ? savedLabel : groupStateLabels[job.state] ?? job.state} description={activeGroupJob(job) ? '任务在后台执行，关闭页面后仍会继续。取消只停止后续操作，保留已完成变更。' : '结果按账号记录。重新核对只读取当前状态，不会重复写入。'} />
        <Space wrap className="section-actions"><Button loading={busy} onClick={() => void jobAction('refresh')}>刷新结果</Button>{activeGroupJob(job) ? <Button disabled={busy} onClick={() => void jobAction('cancel')}>停止后续操作</Button> : <Button disabled={busy} onClick={() => void jobAction('recheck')}>重新核对</Button>}{!activeGroupJob(job) && job.plan.version === groupPlanVersion && job.plan.action === 'members' && !['verified', 'connection_changed'].includes(job.state) && <Button disabled={!canWrite || busy} onClick={() => open({ ...newEditor('members', groupDb), add: job.plan.add ?? [], remove: job.plan.remove ?? [], fixedTargets: true, targets: job.items.filter(i => i.state !== 'verified').map(i => ({ database: i.database!, user: i.user! })) })}>预览未完成账号的修复</Button>}</Space>
        <Table<GroupJobItem> rowKey={(_, i) => String(i)} dataSource={job.items} pagination={{ pageSize: 8, showSizeChanger: false }} scroll={{ x: 560 }} columns={[
          { title: '目标', render: (_, item) => item.user ? `${item.database} / ${item.user}` : item.role ? roleLabel({ db: item.db!, role: item.role }) : item.name },
          { title: '状态', render: (_, item) => groupStateLabels[item.state ?? ''] ?? item.state },
          { title: '结果说明', dataIndex: 'message' },
          { title: '已执行步骤', render: (_, item) => <Space direction="vertical" size={0}>{item.steps?.map((step, i) => <Typography.Text key={i}>{step.name} · {({ acknowledged: '已响应', unknown: '待核对', pending: '待核对', failed: '失败' } as Record<string, string>)[step.state] ?? step.state}</Typography.Text>)}</Space> },
        ]} />
      </>}
    </SideDrawer>
    <SideDrawer rootClassName="group-drawer" title="分组详情" width="min(900px, 100vw)" open={!!detailsKey} onClose={() => setDetailsKey(undefined)} destroyOnClose footer={<Space wrap><Button onClick={() => setDetailsKey(undefined)}>关闭</Button>{details && groupActions(details, 'middle')}</Space>}>
      {error && <FailureAlert title="分组信息加载失败" error={error} feedback={feedback}/>}
      {!details ? <Alert type="info" message="此分组已变化或不再存在，请刷新列表。" /> : <Space direction="vertical" size="middle" style={{ width: '100%' }}>

        <Descriptions column={1} bordered size="small" items={[
          { key: 'role', label: 'MongoDB 角色', children: <Space wrap><Typography.Text copyable>{roleLabel(details)}</Typography.Text>
            <Button size="small" onClick={() => { setDetailsKey(undefined); onRole(roleRef(details)); }}>管理角色</Button></Space> },
          { key: 'name', label: '本地显示名称', children: details.display_name || '使用角色名称' },
          { key: 'description', label: '用途说明', children: details.description || '未填写' },
          { key: 'direct', label: '直接继承', children: <RoleTags roles={details.roles} empty="无" /> },
          { key: 'indirect', label: '间接继承', children: details.permissions_complete ? <RoleTags roles={indirect} empty="无" /> : '权限信息不足' },
        ]} />
        <section><Typography.Title level={5}>直接权限</Typography.Title>
          {details.permissions_complete ? <PrivilegeList value={details.privileges} empty="未配置" /> : '权限信息不足'}</section>
        <section><Typography.Title level={5}>有效权限</Typography.Title>
          {details.permissions_complete ? <PrivilegeList value={details.effective_privileges} empty="无授权" /> : '权限信息不足'}</section>
        <section><Typography.Title level={5}>直接成员（{details.member_count ?? '无法核对'}）</Typography.Title>
          {details.member_count === null ? <Alert type="info" showIcon message="查看完整成员列表需要所有认证库的用户查看权限。" /> :
            <Table<GroupTarget> rowKey={targetKey} dataSource={details.members} size="small" pagination={{ pageSize: 8 }} columns={[
              { title: '认证库', dataIndex: 'database' }, { title: '账号', dataIndex: 'user' },
              { title: '操作', width: 96, render: (_, row) =>
                <AccessButton decision={groupPermissions.check(groupAccess('members', details.db, { users: [row.database], remove: [roleRef(details)] }))}
                  size="small" disabled={!canWrite} onClick={() => open({ ...newEditor('members', details.db, details),
                    remove: [roleRef(details)], targets: [row], fixedTargets: true })}>移出</AccessButton> },
            ]} />}
        </section>
        <section><Typography.Title level={5}>引用此组的角色</Typography.Title>
          {details.references_complete ? <RoleTags roles={details.references} empty="无角色引用" /> :
            <Alert type="warning" message="无法核对全部角色引用。" />}
        </section>
      </Space>}
    </SideDrawer>
  </>;
}
