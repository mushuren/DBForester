import ConnectionUri from './ConnectionUri';
import { confirmedPassword, deliveryRequest, externalReason, passwordOutcome, type DeliveryRequest } from './uriDelivery';
import { ConnectionTarget } from '../../shared/ui/ConnectionTarget';
import { feedbackFor, receiptFeedback, type Feedback } from '../../shared/api/feedback';
import { FailureAlert, TechnicalDetails } from '../../shared/ui/FailureAlert';
import { blocked, relatedTargets } from '../../../shared/permissions';
import { groupInventory, allUsersRule } from '../../../shared/principal-permissions';
import { invalidatePermissions } from '../../shared/api/api';
import { usePermissions } from '../../shared/workspace/usePermissions';
import { AccessButton, AccessHint, accessItem } from '../../shared/ui/AccessButton';
import { PrincipalConnection, principalAccess, draftAccess, groupAccess } from './principalAccess';
import { usePendingEdit,usePendingReview } from '../../shared/workspace/pendingEdits';
import { Alert,Button,Card,Dropdown,Empty,Input,Select,Space,Spin,Table,Tabs,Tag,Typography } from 'antd';
import { SideDrawer, useAppConfirm } from '../../shared/ui/overlays';
import { DownOutlined } from '@ant-design/icons';
import { useEffect,useMemo,useRef,useState } from 'react';
import { ApiError,connectionPath,listFrom,post,postOperation } from '../../shared/api/api';
import { resultOutcome } from '../../shared/api/json';
import type { Database,Execution,Workspace } from '../../shared/types';
import { PageHeading,PermissionNote,ViewOperations } from '../../shared/ui/components';
import { TargetInput } from '../../shared/ui/TargetInput';
import { commandReview, matches, responseFor } from '../../../shared/confirmation';
import { usePageActive,usePageActivity,usePageLeave } from '../../shared/workspace/activity';
import { useDraftState } from '../../shared/workspace/draftState';
import { useRemote } from '../../shared/workspace/useRemote';
import { GroupCatalogContext,GroupOpenContext,GroupTags } from './GroupContext';
import { principalError,readPrincipal } from './principalApi';
import PrincipalEditor from './PrincipalEditor';
import PrincipalGroups,{ type MembershipRequest } from './PrincipalGroupManager';
import { indexAccounts,groupSelector,linkedGroups,matchesGroupFilter,groupLabel,type GroupChangePlan,type GroupJob,type PrincipalGroup } from './principalGroups';
import { actionLabels,buildPrincipalPlan,identityOf,newPrincipalDraft,previewIsCurrent,principalKey,resolveExecutionPlan,verifyPrincipalPlan,type PrincipalAction,type PrincipalDraft,type PrincipalIdentity,type PrincipalKind,type PrincipalPlan,type PrincipalRecord } from './principalModel';
import './principals.css';
import { DatabaseInput,PrincipalChanges,PrincipalDetails,RoleName,RolePreview } from './PrincipalViews';
import { usePrincipalList } from './usePrincipalList';

type Outcome = 'pending' | 'verified' | 'acknowledged' | 'check_failed' | 'mismatch' | 'unknown' | 'failed' | 'noop';
interface Receipt { plan: PrincipalPlan; status: Outcome; message: string; userId?: unknown; uncertain?: boolean; feedback?:Feedback }
interface Panel { target: PrincipalIdentity; mode: 'detail' | 'edit' | 'preview' | 'result'; before?: PrincipalRecord; draft?: PrincipalDraft; plan?: PrincipalPlan; receipt?: Receipt; issued?: { password: string; request: DeliveryRequest }; loading?: boolean; error?: string; feedback?:Feedback; dirty?: boolean }
const outcomes: Record<Outcome, { label: string; type: 'success' | 'warning' | 'error' | 'info' }> = {
  pending: { label: '已转入后台', type: 'info' },
  verified: { label: '已执行，核对一致', type: 'success' }, acknowledged: { label: '密码设置成功', type: 'success' },
  check_failed: { label: '已执行，核对失败', type: 'warning' }, mismatch: { label: '当前状态与预期不一致', type: 'warning' },
  unknown: { label: '执行结果待核对', type: 'warning' }, failed: { label: '执行失败', type: 'error' }, noop: { label: '无需变更', type: 'info' },
};
function actionTitle(target: PrincipalIdentity, action: PrincipalAction) { return actionLabels[action] + (action === 'create' || action === 'delete' ? target.kind === 'users' ? '用户' : '角色' : ''); }
function checkablePlan(plan: PrincipalPlan): PrincipalPlan {
  const command = { ...plan.command }; delete command.pwd;
  return { ...plan, command, before: undefined };
}

export default function Principals({ connection, database }: Workspace) {
  const confirmDialog = useAppConfirm(); const active = usePageActive(), activity = usePageActivity();
  const [kind, setKind] = useState<PrincipalKind>('users'), [scopeDb, setScopeDb] = useState(database), [allUsers, setAllUsers] = useState(false);
  const [groupTab, setGroupTab] = useState(false), [groupFilter, setGroupFilter] = useState('all'), [selectedUsers, setSelectedUsers] = useState<string[]>([]), [groupRequest, setGroupRequest] = useState<MembershipRequest>();
  const [groupDb, setGroupDb] = useState('admin');
  function switchGroupDb(db: string) {
    if (db === groupDb) return;
    setGroupDb(db);
    setGroupFilter('all');
    setSelectedUsers([]);
    setInspectGroup(undefined);
    setPages(old => ({ ...old, users: 1 }));
  }
  const [inspectGroup, setInspectGroup] = useState<string>();
  const [searches, setSearches] = useState({ users: '', roles: '' }), [roleType, setRoleType] = useState('all'), [pages, setPages] = useState({ users: 1, roles: 1 });
  const access=usePermissions(connection,scopeDb,'','',[{database:'admin',collection:''},{database:groupDb,collection:''}]);
  const allDecision=access.check(allUsersRule);
  const readDecision=kind==='users'?(allUsers?allDecision:access.operations.viewUser):access.operations.viewRole;
  const canRead=!blocked(readDecision), canWrite=connection.role==='admin'&&!connection.read_only;
  const inventory = access.check(groupInventory(groupDb));
  const inventoryReason = !groupDb.trim() ? '请选择分组所属库。' : blocked(inventory);
  const members = access.check(groupAccess('members', groupDb));
  const createDecision=access.check(principalAccess({connectionId:connection.id,kind,database:scopeDb||database,name:''},'create'));
  const userRead=allUsers?allDecision:access.operations.viewUser;
  const users = usePrincipalList(connection.id, { kind: 'users', database: scopeDb, allUsers }, active && !groupTab && kind === 'users' && canRead && (!!scopeDb.trim() || allUsers), userRead.state==='denied');
  const roles = usePrincipalList(connection.id, { kind: 'roles', database: scopeDb }, active && !groupTab && kind === 'roles' && canRead && !!scopeDb.trim(), access.operations.viewRole.state==='denied');
  const groupPath = connectionPath(connection.id) + '/principal-groups?role_db=' + encodeURIComponent(groupDb);
  const groupCatalog = useRemote<{ role_db: string; groups: PrincipalGroup[] }>(inventoryReason ? null : groupPath,
    0, { active, staleTime: 0, refreshOnInvalidate: true });
  const unavailable = inventoryReason || groupCatalog.error ||
    (groupCatalog.data?.role_db !== groupDb || groupCatalog.invalidated ? '正在读取分组。' : undefined);
  const groups = useMemo(() => unavailable ? [] : groupCatalog.data?.groups ?? [], [unavailable, groupCatalog.data]);
  const groupIndex = useMemo(() => new Map(groups.map(group => [groupSelector(group), group])), [groups]);
  function refreshGroups() { groupCatalog.reload(); void users.refresh(); void roles.refresh(); }
  useEffect(() => { setSelectedUsers([]); }, [scopeDb, allUsers, groupFilter, searches.users, userRead.state==='denied']);
  useEffect(() => {
    if ((!unavailable || groupCatalog.error) && !['all', 'ungrouped'].includes(groupFilter) &&
      !groupIndex.has(groupFilter)) setGroupFilter('all');
  }, [groupIndex, groupCatalog.error, groupFilter, unavailable]);
  const list = kind === 'users' ? users : roles;
  const metadata = useRemote<unknown>(connectionPath(connection.id) + '/databases', 0, { active });
  const databases = [...new Set([database, 'admin', ...listFrom<Database>(metadata.data, 'databases').map(row => row.name)])];
  const [uriRequest, setUriRequest] = useState<DeliveryRequest>();
  const [panel, setPanel] = useState<Panel>(), [confirmation, setConfirmation] = useState(''), [busy, setBusy] = useState(false), [lastResult, setLastResult] = useState<Receipt>();
  const [savedEdit,saveEdit,clearSavedEdit,clearPrivateEdit,editField]=useDraftState<{target:PrincipalIdentity;before?:PrincipalRecord;draft:Omit<PrincipalDraft,'password'>}|undefined>('principal-edit',undefined,{jsonPaths:['draft.privileges','draft.extra']});
  const editingDraft=panel?.draft??savedEdit?.draft;
  const editDb=editingDraft?.target.database||scopeDb;
  const editRule=panel?.draft && draftAccess(panel.draft,panel?.before,panel?.plan?.command);
  const editorAccess=usePermissions(panel&&editingDraft?connection:undefined,editDb,'','',
    editRule?relatedTargets({database:editDb,collection:''},editRule):[]);
  const editDecision=editRule?editorAccess.check(editRule):undefined;
  const editPending=usePendingEdit({key:'principal-edit',label:editingDraft?actionTitle(editingDraft.target,editingDraft.action)+(editingDraft.target.name?' · '+editingDraft.target.name:''):'用户或角色编辑',fields:[editField],changed:!!panel?.draft?.password,database:editingDraft?.target.database,collection:'',locator:{kind:'principal'}});
  const actuallyChanged=editField.changed||!!panel?.draft?.password;
  usePendingReview(group=>{if(group.locator.kind!=='principal'||!canWrite||(!panel?.draft&&!savedEdit))return false;setGroupTab(false);if(savedEdit&&!panel?.draft){sequence.current++;setPanel({...savedEdit,mode:'edit',draft:{...savedEdit.draft,password:''},dirty:true});}else if(panel?.draft)setPanel({...panel,mode:'edit'});return true;});
  function startEdit(target:PrincipalIdentity,action:PrincipalAction,before?:PrincipalRecord){const draft=newPrincipalDraft(target,action,before);const {password:_password,...ordinary}=draft;clearSavedEdit({target,before,draft:ordinary});setPanel({target,mode:'edit',before,draft});}
  const sequence = useRef(0), pending = useRef(false), mounted = useRef(true), discard = useRef<ReturnType<typeof confirmDialog>>();
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; sequence.current++; discard.current?.destroy(); }; }, []);
  usePageLeave(() => { setUriRequest(undefined); clearPrivateEdit(); sequence.current++; discard.current?.destroy(); setPanel(undefined); setConfirmation(''); setLastResult(undefined); setGroupRequest(undefined); setSelectedUsers([]); });
  function present(ticket: number) { return mounted.current && sequence.current === ticket && (!activity || activity.alive && activity.active); }
  function close() {
    if (busy) return;
    const finish = () => { if(panel?.draft)clearSavedEdit(); sequence.current++; setPanel(undefined); setConfirmation(''); };
    if (actuallyChanged && panel && ['edit', 'preview'].includes(panel.mode)) discard.current = confirmDialog({ title: '放弃未提交的更改？', content: '关闭后将清除本次编辑内容，数据库不会发生变更。', okText: '放弃更改', cancelText: '继续编辑', onOk: finish });
    else finish();
  }
  async function open(target: PrincipalIdentity, action?: PrincipalAction) {
    if (pending.current || blocked(rowAccess.check(principalAccess(target,action)))) return;
    const ticket = ++sequence.current; setConfirmation('');
    if (action === 'create') { startEdit(target,action); return; }
    setPanel({ target, mode: action ? 'edit' : 'detail', loading: true });
    try {
      const before = await readPrincipal(target); if (!present(ticket)) return;
      if (!before) throw new Error('该目标已不存在，请刷新列表。');
      if(action)startEdit(target,action,before);else setPanel({target,mode:'detail',before});
    } catch (e) { if (present(ticket)) setPanel({ target, mode: action ? 'edit' : 'detail', error: principalError(e), feedback: feedbackFor(e) }); }
  }
  async function preview() {
    if (!panel?.draft || pending.current || blocked(editDecision)) return;
    const ticket = sequence.current, draft = panel.draft;
    pending.current = true; setBusy(true);
    try {
      const original = buildPrincipalPlan(draft, panel.before);
      const before = await readPrincipal(draft.target); if (!present(ticket)) return;
      if (!previewIsCurrent(original, before)) throw new Error('正在编辑的字段已被修改，请关闭后重新打开目标。');
      let plan = ['grant', 'revoke'].includes(draft.action) ? buildPrincipalPlan(draft, before) : { ...original, before };
      if (draft.action === 'create' && draft.target.kind === 'users' && draft.groups?.length) {
        const { pwd, ...command } = plan.command;
        const groupPlan = await post<GroupChangePlan>(connectionPath(connection.id) + '/principal-groups/plans', { action: 'create_user', database: draft.target.database, groups: draft.groups, command });
        if (!present(ticket)) return;
        plan = { ...plan, command: { ...groupPlan.command, ...(pwd !== undefined ? { pwd } : {}) }, groupPlan,
          changes: [...plan.changes, { label: '用途分组', before: '未分组', after: groupPlan.groups.map(groupLabel).join('、') }] };
      }
      setPanel({ ...panel, target: draft.target, before, plan, mode: 'preview', error: '', dirty: true }); setConfirmation('');
    } catch (e) { if (present(ticket)) setPanel(old => old && ({ ...old, error: principalError(e), feedback: feedbackFor(e) })); }
    finally { pending.current = false; if (mounted.current) setBusy(false); }
  }
  async function check(receipt: Receipt): Promise<Receipt> {
    if (receipt.plan.action === 'reset_password') return receipt;
    try {
      const current = await readPrincipal(receipt.plan.target);
      const matched = verifyPrincipalPlan(receipt.plan, current);
      return { ...receipt, userId: current?.userId, status: matched ? receipt.uncertain ? 'unknown' : 'verified' : 'mismatch', message: matched ? receipt.uncertain ? '当前可读取状态符合预期；原请求是否执行仍无法确认，未重新提交写入。' : '已重新读取目标，当前状态符合本次变更。' : '已读取目标，但当前状态与本次预期不同，请查看详情后处理。' };
    } catch (e) { return { ...receipt, status: receipt.uncertain ? 'unknown' : 'check_failed', feedback:feedbackFor(e), message: principalError(e) + ' 未重新提交写入。' }; }
  }
  function ruleFor(plan: PrincipalPlan) {
    return plan.groupPlan?.requirement ?? commandReview(connection, { database:plan.target.database, command:plan.command });
  }
  const rule = panel?.mode === 'preview' && panel.plan && !panel.plan.noChange ? ruleFor(panel.plan) : undefined;
  async function execute() {
    if (!panel?.plan || !panel.draft || pending.current || !canWrite || blocked(editDecision)) return;
    const snapshot = panel, initial = panel.plan, draft = panel.draft, ticket = sequence.current;
    const submitted=editPending.capture();
    if (rule && !matches(rule, responseFor(rule,confirmation))) { setPanel({ ...panel, feedback:undefined, error: '确认内容不匹配，请核对后输入。' }); return; }
    pending.current = true; setBusy(true);
    try {
      const current = await readPrincipal(initial.target); if (!present(ticket)) return;
      if (!previewIsCurrent(initial, current)) { setPanel({ ...snapshot, feedback:undefined, mode: 'edit', before: current, plan: undefined, error: '目标状态已变化，请重新预览并核对差异。' }); setConfirmation(''); return; }
      const plan = resolveExecutionPlan(initial, draft, current), safePlan = checkablePlan(plan);
      const proof = rule && responseFor(rule, confirmation);
      if (!plan.noChange && (!rule || !matches(ruleFor(plan), proof))) {
        setConfirmation(''); setPanel({...snapshot,feedback:undefined,mode:'edit',plan:undefined,error:'授权内容已变化，请重新预览。'}); return;
      }
      let receipt: Receipt = { plan: safePlan, status: 'noop', message: '目标已经满足要求，没有发送变更命令。' }, issued: Panel['issued'];
      if (!plan.noChange) {
        let password: unknown;
        try {
          let outcome: string | undefined, feedback:Feedback|undefined;
          if (plan.groupPlan) {
            const job = await post<GroupJob>(connectionPath(connection.id) + '/principal-groups/plans/' + plan.groupPlan.id + '/execute', { confirmation: proof, command: plan.command });
            outcome = job.state === 'verified' ? 'succeeded' : job.state === 'failed' ? 'failed' : 'unknown';
          } else {
            const response = await postOperation<Execution>(connectionPath(connection.id) + '/execute', { database: plan.target.database, command: plan.command, mode: 'operation', confirmation: proof });
            outcome = plan.command.pwd === undefined ? resultOutcome(response) : passwordOutcome(response);
            feedback=receiptFeedback(response,Object.keys(plan.command)[0]);
          }
          if (outcome === 'pending') receipt = { plan: safePlan, feedback, status: 'pending', uncertain: true, message: '请在操作记录中查看执行进度，勿重复提交。' };
          else if (['partial', 'unknown'].includes(outcome || '')) receipt = { plan: safePlan, feedback, status: 'unknown', uncertain: true, message: '无法确认原请求的执行结果，请先核对目标；不会自动重复提交。' };
          else if (outcome === 'failed') receipt = { plan: safePlan, status: 'failed', message: '数据库未完成本次操作，请检查目标和参数。' };
          else {
            const reset = plan.action === 'reset_password';
            receipt = { plan: safePlan, status: reset ? 'acknowledged' : 'check_failed',
              message: reset ? '数据库已确认密码修改。' : '数据库已确认执行，正在核对目标。' };
            if (outcome === 'succeeded') password = plan.command.pwd;
          }
        } catch (e) {
          const outcome = e instanceof ApiError ? resultOutcome(e.details) : undefined;
          const uncertain = !(e instanceof ApiError) || ['unknown', 'partial', 'pending'].includes(outcome || '') || e.status >= 500 && outcome !== 'failed';
          receipt = { plan: safePlan, status: outcome === 'succeeded' ? 'check_failed' : uncertain ? 'unknown' : 'failed', uncertain, feedback:feedbackFor(e,Object.keys(plan.command)[0]), message: principalError(e) };
        }
        delete plan.command.pwd;
        if (receipt.status === 'check_failed' && present(ticket)) receipt = await check(receipt);
        const confirmed = confirmedPassword(plan.target, plan.action, receipt.status, password, plan.command.digestPassword);
        if (confirmed && !receipt.uncertain) {
          issued = { password: confirmed, request: deliveryRequest(connection, plan.target, receipt.userId ?? current?.userId) };
        }
        if (issued && plan.action === 'create' && receipt.status === 'verified') receipt.message = '账号与角色已核对，密码已设置。';
        refreshGroups();
      }
      const completed=['verified','acknowledged','noop'].includes(receipt.status);
      if(completed)submitted.accept();else if(receipt.status!=='failed')submitted.review();
      if (present(ticket)) { setLastResult(receipt); setPanel(completed?{target:initial.target,mode:'result',receipt,issued}:{...snapshot,mode:'edit',plan:undefined,receipt,error:"",feedback:undefined}); setConfirmation(''); }
    } catch (e) { if (present(ticket)) setPanel(old => old && ({ ...old, error: principalError(e), feedback: feedbackFor(e) })); }
    finally { pending.current = false; if (mounted.current) setBusy(false); }
  }
  async function recheck(receipt: Receipt) {
    if (pending.current) return; const ticket = ++sequence.current; pending.current = true; setBusy(true);
    setPanel({ target: receipt.plan.target, mode: 'result', receipt });
    try { const result = await check(receipt); if (present(ticket)) { setLastResult(result); setPanel({ target: result.plan.target, mode: 'result', receipt: result }); void list.refresh(); } }
    finally { pending.current = false; if (mounted.current) setBusy(false); }
  }
  const search = searches[kind].toLowerCase();
  const rows = list.rows.filter(row => {
    if (kind === 'roles' && roleType !== 'all' && !!row.isBuiltin !== (roleType === 'builtin')) return false;
    if (kind === 'users' && groupFilter !== 'all' && (unavailable || !matchesGroupFilter(row, groupFilter, groupIndex))) return false;
    if (!search) return true;
    const own = row.role && groupIndex.get(groupSelector({ db: row.db, role: row.role }));
    const labels = linkedGroups(row, groupIndex).map(groupLabel);
    if (own) labels.push(groupLabel(own));
    return [row.db, row.user, row.role, ...row.roles.flatMap(ref => [ref.db, ref.role]), ...labels]
      .some(value => value?.toLowerCase().includes(search));
  });
  const start=(Math.min(pages[kind],Math.max(1,Math.ceil(rows.length/10)))-1)*10;
  const rowAccess=usePermissions(connection,scopeDb,'','',[
    {database:'admin',collection:''},
    ...rows.slice(start,start+10).map(row=>({database:row.db,collection:''})),
  ]);
  function adjustGroups(rows: PrincipalRecord[], refresh = false) {
    const accounts = indexAccounts(rows);
    if (accounts.size) setGroupRequest({
      targets: [...accounts.values()].map(account => account.target),
      accounts: refresh ? undefined : accounts,
    });
  }
  function actionItems(row: PrincipalRecord) {
    const target = identityOf(connection.id, kind, row), disabled = !canWrite || !!row.isBuiltin || busy;
    const items: { key: PrincipalAction; label: string; danger?: boolean; disabled?: boolean }[] = [
      ...(kind === 'roles' ? [{ key: 'privileges' as const, label: '编辑直接权限' }] : []),
      { key: 'grant', label: kind === 'users' ? '追加角色' : '追加继承角色' }, { key: 'revoke', label: kind === 'users' ? '撤销角色' : '撤销继承角色' }, { key: 'replace_roles', label: kind === 'users' ? '替换全部角色' : '替换全部继承角色' },
      { key: 'attributes', label: '编辑属性' }, { key: 'delete', label: kind === 'users' ? '删除用户' : '删除角色', danger: true },
    ];
    return { items: [...items.map(item => {
      const entry=accessItem(item.key,item.label,rowAccess.check(principalAccess(target,item.key)));
      return {...item,...entry,disabled:disabled||entry.disabled};
    }), ...(kind === 'users' ? [accessItem('groups','调整用途分组',members)] : [])], onClick: ({ key }: { key: string }) => key === 'groups' ? adjustGroups([row], !!users.error || users.loading) : void open(target, key as PrincipalAction) };
  }
  const target = panel?.draft?.target ?? panel?.target, receipt = panel?.receipt, editorTicket = sequence.current;
  const roleColumn = kind === 'users' ? '直接角色' : '直接继承角色';
  return <PrincipalConnection.Provider value={connection}><GroupCatalogContext.Provider value={{ groups: groupIndex, db: groupDb, unavailable, setDb: switchGroupDb }}><GroupOpenContext.Provider value={!panel || panel.mode === 'detail' ? group => { setPanel(undefined); setGroupTab(true); setInspectGroup(groupSelector(group)); } : undefined}>
    <PageHeading title="MongoDB 用户与角色" extra={!groupTab && <AccessButton decision={createDecision} type="primary" disabled={busy} onClick={() => void open({ connectionId: connection.id, kind, database: scopeDb || database, name: '' }, 'create')}>{kind === 'users' ? '创建用户' : '创建角色'}</AccessButton>} />
    <PermissionNote connection={connection} admin />
    <Tabs activeKey={groupTab ? 'groups' : kind} onChange={value => { if (!panel) { setGroupTab(value === 'groups'); if (value !== 'groups') setKind(value as PrincipalKind); } }} items={[{ key: 'users', label: '数据库用户' }, { key: 'roles', label: '数据库角色' }, { key: 'groups', label: '用途分组' }]} />
    {!groupTab && <>
    {savedEdit&&editField.changed&&!panel&&<Alert className="section-actions" type="info" message={'未提交编辑 · '+savedEdit.target.database+' / '+savedEdit.draft.target.name} action={<Space><Button onClick={()=>{sequence.current++;setPanel({...savedEdit,mode:'edit',draft:{...savedEdit.draft,password:''},dirty:true});}}>继续编辑</Button><Button onClick={()=>clearSavedEdit()}>清空草稿</Button></Space>}/>}
    <div className="principal-toolbar">
      <div className="control-field"><label>{kind === 'users' ? '账号所属库（认证库）' : '角色所属库'}</label><DatabaseInput label="列表数据库范围" value={scopeDb} onChange={value => { setScopeDb(value); setPages({ users: 1, roles: 1 }); }} databases={databases} disabled={kind === 'users' && allUsers} /></div>
      <div className="control-field"><label>查询范围</label>{kind === 'users' ? <Select aria-label="用户查询范围" value={allUsers ? 'all' : 'database'} onChange={value => { setAllUsers(value === 'all'); setPages(old => ({ ...old, users: 1 })); }} options={[{ value: 'database', label: '指定认证库' }, { value:'all',disabled:!!blocked(allDecision),label:<AccessHint reason={blocked(allDecision)} label="当前连接全部用户">当前连接全部用户</AccessHint> }]} /> : <Select aria-label="角色类型" value={roleType} onChange={value => { setRoleType(value); setPages(old => ({ ...old, roles: 1 })); }} options={[{ value: 'all', label: '全部角色' }, { value: 'custom', label: '自定义角色' }, { value: 'builtin', label: '内置角色' }]} />}</div>
      <div className="control-field"><label>搜索已加载结果</label><Input aria-label="搜索已加载结果" allowClear placeholder="名称、数据库、角色或用途" value={searches[kind]} onChange={e => { setSearches({ ...searches, [kind]: e.target.value }); setPages(old => ({ ...old, [kind]: 1 })); }} /></div>
      <AccessButton decision={readDecision} disabled={!scopeDb.trim() && !allUsers} loading={list.loading} onClick={() => { void list.refresh(); groupCatalog.reload(); }}>刷新列表</AccessButton>
    </div>
    {kind === 'users' && <><Typography.Paragraph type="secondary">账号所属库用于识别和认证账号；可以访问哪些数据库，由其角色决定。</Typography.Paragraph><Space wrap className="section-actions"><div className="principal-group-scope"><span>分组所属库</span><DatabaseInput label="用户列表分组所属库" databases={databases} value={groupDb} onChange={switchGroupDb} /></div>
      <Select disabled={!!unavailable} aria-label="用途分组筛选" style={{ width: 220 }} value={groupFilter} onChange={value => { setGroupFilter(value); setPages(old => ({ ...old, users: 1 })); }} options={[{ value: 'all', label: '全部用途分组' }, { value: 'ungrouped', label: '本库未分组' }, ...groups.map(g => ({ value: groupSelector(g), label: groupLabel(g) }))]} /><AccessButton decision={members} disabled={!canRead || !selectedUsers.length || !!list.error || !!unavailable} onClick={() => {
        const selected = new Set(selectedUsers);
        adjustGroups(users.rows.filter(row => selected.has(principalKey(identityOf(connection.id, 'users', row)))), users.loading);
      }}>批量调整分组（{selectedUsers.length}）</AccessButton>{!!selectedUsers.length && <Button onClick={() => setSelectedUsers([])}>清除选择</Button>}</Space></>}
    {!canRead && <Alert type="info" showIcon message={blocked(readDecision)} />}
    {list.error && <FailureAlert title={kind==='users'?'用户列表加载失败':'角色列表加载失败'} error={list.error} feedback={list.feedback}
      action={canRead&&<Button size="small" onClick={()=>void list.refresh()}>重新加载</Button>}>
      {list.loaded ? '仍显示上次成功读取的数据，尚未更新。' : '尚未取得完整列表，不能据此判断账号或角色不存在。'}
    </FailureAlert>}
    <Card>
      <Typography.Paragraph type="secondary">已加载 {list.rows.length} 项，匹配 {rows.length} 项；搜索和分页仅针对本次已加载结果。</Typography.Paragraph>
      <Table<PrincipalRecord> className="principal-table" tableLayout="fixed" size="middle" scroll={{ x: kind === 'users' ? 912 : 820 }}
        rowSelection={kind === 'users' && !blocked(members) ? { selectedRowKeys: selectedUsers, onChange: keys => setSelectedUsers(keys.map(String)) } : undefined}
        rowKey={row => principalKey(identityOf(connection.id, kind, row))} dataSource={rows} loading={list.loading}
        pagination={{ current: Math.min(pages[kind], Math.max(1, Math.ceil(rows.length / 10))), pageSize: 10, showSizeChanger: false, onChange: page => setPages(old => ({ ...old, [kind]: page })) }}
        locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={readDecision.state==='checking' ? '正在检测访问权限' : !canRead ? '当前无读取权限' : list.error ? '列表加载失败' : !list.loaded ? '尚未加载' : searches[kind] ? '没有匹配结果，请调整搜索条件' : kind === 'roles' && roleType === 'custom' ? '此范围没有自定义角色，可创建角色或查看内置角色' : '此范围没有用户或角色'} /> }}
        columns={[
          { title: kind === 'users' ? '用户名' : '角色名', width: kind === 'users' ? 144 : 244, render: (_, row) => {
            if (kind === 'users') return <div className="principal-name">{row.user}</div>;
            const role = { db: row.db, role: row.role! };
            return <div className="principal-role-name">
              <RoleName role={role} compact hideDatabase />
              <Tag color={row.isBuiltin ? 'default' : 'blue'}>{row.isBuiltin ? '内置' : '自定义'}</Tag>
            </div>;
          } },
          { title: kind === 'users' ? '账号所属库（认证库）' : '角色所属库', width: kind === 'users' ? 164 : 170, dataIndex: 'db' },
          ...(kind === 'users' ? [{ title: '用途归属', width: 132, render: (_: unknown, row: PrincipalRecord) => <GroupTags row={row} compact /> }] : []),
          { title: roleColumn, render: (_, row) => <RolePreview roles={row.roles} label={roleColumn} /> },
          { title: '操作', width: kind === 'users' ? 320 : 184, render: (_, row) => <div className="principal-actions">
            <AccessButton decision={rowAccess.check(principalAccess(identityOf(connection.id,kind,row)))} type="link" size="small" disabled={busy} onClick={() => void open(identityOf(connection.id, kind, row))}>查看详情</AccessButton>
            {kind === 'users' && <AccessButton type="link" size="small" disabled={busy}
              reason={externalReason(row)} decision={rowAccess.check(principalAccess(identityOf(connection.id,kind,row)))}
              onClick={() => setUriRequest(deliveryRequest(connection, identityOf(connection.id,kind,row), row.userId))}>复制 URI</AccessButton>}
            {kind === 'users' && <AccessButton decision={rowAccess.check(principalAccess(identityOf(connection.id,kind,row),'reset_password'))} type="link" size="small" disabled={busy || row.db === '$external'}
              onClick={() => void open(identityOf(connection.id, kind, row), 'reset_password')}>重置密码</AccessButton>}
            <AccessHint reason={blocked(access.check({minimum:'admin',write:true}))} label={kind==='users'?'管理用户':'管理角色'}>
            <Dropdown menu={actionItems(row)} trigger={['click']} disabled={!canWrite || !!row.isBuiltin || busy}>
              <Button type="link" size="small">{kind === 'users' ? '管理用户' : '管理角色'}<DownOutlined aria-hidden="true" /></Button>
            </Dropdown></AccessHint>
          </div> },
        ]} />
    </Card>
    {lastResult && <Card className="section-card" title="最近一次操作"><Typography.Paragraph>{actionTitle(lastResult.plan.target, lastResult.plan.action)} · {lastResult.plan.target.database} / {lastResult.plan.target.name}</Typography.Paragraph><Alert showIcon type={outcomes[lastResult.status].type} message={outcomes[lastResult.status].label} description={lastResult.message} /><Space className="section-actions"><Button disabled={busy} onClick={() => { sequence.current++; setPanel({ target: lastResult.plan.target, mode: 'result', receipt: lastResult }); }}>查看结果</Button>{lastResult.plan.action !== 'reset_password' && ['unknown', 'check_failed', 'mismatch'].includes(lastResult.status) && <Button disabled={busy} onClick={() => void recheck(lastResult)}>重新核对</Button>}</Space></Card>}
    </>}
    <PrincipalGroups groupDb={groupDb} onGroupDb={switchGroupDb}
      onRole={role => {
        setGroupTab(false); setKind('roles'); setScopeDb(role.db); setRoleType('custom');
        setSearches(old => ({ ...old, roles: role.role })); setPages(old => ({ ...old, roles: 1 }));
      }}
      inventoryReason={inventoryReason} inspectRequest={inspectGroup} onInspectHandled={() => setInspectGroup(undefined)} onReviewOpen={()=>{setGroupTab(true);setPanel(undefined);}} connection={connection} databases={databases} groups={groups} visible={groupTab} request={groupRequest} onRequestHandled={() => setGroupRequest(undefined)} onChanged={()=>{invalidatePermissions(connection.id);refreshGroups();}} loading={inventory.state === 'checking' || groupCatalog.loading || groupCatalog.refreshing} error={groupCatalog.error} feedback={groupCatalog.feedback} />
    {uriRequest && <ConnectionUri dialog connection={connection} request={uriRequest} databases={databases}
      onClose={() => setUriRequest(undefined)} />}
    <SideDrawer rootClassName="principal-drawer" title={panel?.mode === 'detail' ? '查看详情' : panel?.mode === 'preview' ? '预览变更' : panel?.mode === 'result' ? '操作结果' : panel?.draft ? actionTitle(panel.draft.target, panel.draft.action) : '加载目标'} open={!!panel} onClose={close} width="min(840px, 100%)" destroyOnClose closable={!busy} maskClosable={!busy} keyboard={!busy} footer={panel && <Space wrap><Button disabled={busy} onClick={close}>关闭</Button>{panel.mode === 'edit' && panel.draft && <AccessButton decision={editDecision} type="primary" loading={busy} onClick={() => void preview()}>预览变更</AccessButton>}{panel.mode === 'preview' && <><Button disabled={busy} onClick={() => { setPanel({ ...panel, mode: 'edit', plan: undefined, error: '' }); setConfirmation(''); }}>返回修改</Button><AccessButton decision={editDecision} type="primary" danger={panel.plan?.action === 'delete' || panel.plan?.action === 'replace_roles'} loading={busy} disabled={!!rule && !matches(rule,responseFor(rule,confirmation))} onClick={() => void execute()}>{rule?.action ?? '完成核对'}</AccessButton></>}</Space>}>
      {target && <div className="principal-target"><ConnectionTarget connection={connection}/><Typography.Paragraph>{target.kind === 'users' ? '账号所属库' : '角色所属库'}：{target.database || '待填写'}　{target.kind === 'users' ? '用户名' : '角色名'}：{target.name || '待填写'}</Typography.Paragraph></div>}
      {panel?.draft && blocked(editDecision) && <Alert type="warning" message={blocked(editDecision)} showIcon/>}
      {panel?.loading && <Spin />}{panel?.error && <FailureAlert title="账号或角色操作未完成" error={panel.error} feedback={panel.feedback}/>}
      {panel?.mode === 'detail' && panel.before && <>{panel.target.kind === 'users' && <AccessButton decision={members} className="section-actions" onClick={() => { adjustGroups([panel.before!]); sequence.current++; setPanel(undefined); }}>调整用途分组</AccessButton>}<PrincipalDetails key={principalKey(panel.target)} target={panel.target} row={panel.before} /></>}
      {panel?.mode === 'edit' && panel.draft && <PrincipalEditor key={principalKey(panel.target) + panel.draft.action} draft={panel.draft} before={panel.before} databases={databases} disabled={busy} onChange={draft => {
        // An editor clears sensitive JSON during page leave. Its final callback
        // must not restore an already closed or replaced Drawer.
        if (present(editorTicket)) { const {password: _password,...ordinary}=draft;saveEdit({target:panel.target,before:panel.before,draft:ordinary});setPanel(current => current?.mode === 'edit' ? { ...current, draft, dirty: true, error: '' } : current); }
      }} />}
      {panel?.mode === 'preview' && panel.plan && <>
        {rule?.detail && <Alert type="warning" showIcon message={rule.detail} className="section-actions"/>}
        <PrincipalChanges plan={panel.plan} />
        {rule && <TargetInput key={rule.target} rule={rule} value={confirmation} onChange={setConfirmation} disabled={busy}/>}
      </>}
      {receipt && <><Alert showIcon type={outcomes[receipt.status].type} message={outcomes[receipt.status].label} description={<>
        <div>{receipt.feedback?.info?.reason || receipt.message}</div>
        {receipt.feedback?.info && <div>{receipt.feedback.info.hint}</div>}
        {receipt.uncertain && (receipt.plan.groupPlan ? <div>请核对分组任务记录，勿重复提交。</div> : <ViewOperations id={receipt.feedback?.operationId}/>)}
        {receipt.feedback&&<TechnicalDetails feedback={receipt.feedback}/>}
      </>}/>{receipt.plan.action === 'reset_password' && receipt.status === 'unknown' && <Typography.Paragraph className="section-actions">读取账号信息无法核对新密码，请通过预期的认证方式确认后再处理。</Typography.Paragraph>}
      {panel?.issued && <Card size="small" className="section-card" title="连接信息">
        <ConnectionUri connection={connection} request={panel.issued.request} issued={panel.issued.password} databases={databases}
          onClose={() => { if (present(editorTicket)) { sequence.current++; setPanel(undefined); } }} />
      </Card>}
      <Space className="section-actions">{receipt.plan.action !== 'reset_password' && ['unknown', 'check_failed', 'mismatch'].includes(receipt.status) && <Button loading={busy} onClick={() => void recheck(receipt)}>重新核对</Button>}<Button disabled={busy} onClick={() => void open(receipt.plan.target)}>查看当前详情</Button></Space></>}
    </SideDrawer>
  </GroupOpenContext.Provider></GroupCatalogContext.Provider></PrincipalConnection.Provider>;
}
