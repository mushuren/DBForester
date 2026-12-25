import test from 'node:test';
import assert from 'node:assert/strict';
import { indexAccounts, memberCandidates, membershipChoices, groupDeleteRestriction, groupLabel, groupName, groupSelector, groupWriteRestriction, linkedGroups, matchesGroupFilter, type MembershipEdit, type PrincipalGroup } from '../../src/web/features/principals/principalGroups.ts';
import { buildPrincipalPlan, newPrincipalDraft, verifyPrincipalPlan, type PrincipalRecord } from '../../src/web/features/principals/principalModel.ts';

const role = { db: 'admin', role: 'dbForester_group_one' };
const direct = { db: 'orders', role: 'read' };
const user: PrincipalRecord = { db: 'admin', user: 'alice', roles: [direct, role],
  customData: { dbForester: { groupIds: ['one', 'foreign'] }, owner: 'library' } };
const target = { connectionId: 'connection', kind: 'users' as const, database: 'admin', name: 'alice' };
const group: PrincipalGroup = {
  ...role, display_name: '项目 A', description: '', revision: 1,
  roles: [], inherited_roles: [], privileges: [], effective_privileges: [], permissions_complete: true,
  members: [], member_count: 0, references: [], references_complete: true,
};

test('删除需核对全部直接成员和角色引用', () => {
  const references = [role, direct];
  assert.equal(groupDeleteRestriction(group), '');
  assert.match(groupDeleteRestriction({ ...group, member_count: null }), /无法核对/);
  assert.match(groupDeleteRestriction({ ...group, references_complete: false }), /无法核对/);
  assert.equal(groupDeleteRestriction({ ...group, member_count: 4 }), '该分组还有 4 名成员，请先移出全部成员再删除。');
  assert.equal(groupDeleteRestriction({ ...group, references }), '该分组仍被 2 个角色引用，请先解除引用再删除。');
  assert.equal(groupDeleteRestriction({ ...group, member_count: 4, references }), '该分组还有 4 名成员，并被 2 个角色引用。请先移出成员并解除引用。');
});

test('连接权限、只读及加载状态各自提供分组限制原因', () => {
  const admin = { role: 'admin', read_only: false } as const;
  assert.equal(groupWriteRestriction(admin, false, ''), '');
  assert.match(groupWriteRestriction({ ...admin, role: 'editor' }, false, ''), /管理员/);
  assert.match(groupWriteRestriction({ ...admin, read_only: true }, false, ''), /只读/);
  assert.match(groupWriteRestriction(admin, true, ''), /正在获取/);
  assert.match(groupWriteRestriction(admin, false, 'error'), /未能获取/);
});

test('用户角色管理可撤销任何直接角色，历史名称无特殊行为', () => {
  const draft = newPrincipalDraft(target, 'replace_roles', user);
  assert.deepEqual(draft.roles, [direct, role]);
  draft.roles = [direct];
  const plan = buildPrincipalPlan(draft, user);
  assert.deepEqual(plan.command, { updateUser: 'alice', roles: [direct] });
  assert.equal(verifyPrincipalPlan(plan, { ...user, roles: [direct] }), true);
  assert.equal(verifyPrincipalPlan(plan, user), false);
  const revoke = buildPrincipalPlan({ ...draft, action: 'revoke', roles: [role] }, user);
  assert.deepEqual(revoke.command, { revokeRolesFromUser: 'alice', roles: [role] });
  const grant = buildPrincipalPlan({ ...draft, action: 'grant', roles: [role] }, { ...user, roles: [] });
  assert.deepEqual(grant.command, { grantRolesToUser: 'alice', roles: [role] });
});

test('成员归属只看直接角色，身份包含所属库，与本地显示名称及用户资料无关', () => {
  const other = { ...group, db: 'literature' };
  const row = { ...user, roles: [direct], inheritedRoles: [role] };
  const catalog = new Map([group, other].map(g => [groupSelector(g), g]));
  assert.deepEqual(linkedGroups(row, catalog), []);
  const withoutMetadata = { ...user, customData: {} };
  assert.deepEqual(linkedGroups(withoutMetadata, catalog), [group]);
  assert.equal(matchesGroupFilter(user, groupSelector(other), catalog), false);
  assert.equal(matchesGroupFilter(user, groupSelector(group), catalog), true);
  assert.equal(matchesGroupFilter(row, 'ungrouped', catalog), true);
  assert.equal(groupName({ ...group, display_name: '' }), role.role);
  assert.equal(groupLabel(other), '项目 A · literature / ' + role.role);
});

test('创建账号时合并去重，保留跨库同名角色和管理员填写的备注', () => {
  const other = { ...role, db: 'literature' };
  const draft = newPrincipalDraft(target, 'create');
  const { command } = buildPrincipalPlan({ ...draft, password: 'test', roles: [direct, role], groups: [role, other], note: '文献' });
  assert.deepEqual(command.roles, [direct, role, other]);
  assert.deepEqual(command.customData, { description: '文献' });
});

test('删除账号独立确认并列出将失去的全部直接授权', () => {
  const plan = buildPrincipalPlan(newPrincipalDraft(target, 'delete', user), user);
  assert.deepEqual(plan.command, { dropUser: 'alice' });
  assert.deepEqual(plan.changes[0], { label: '直接角色', before: [direct, role], after: [] });
});

test('只调整备注时原有资料保持原样', () => {
  const draft = newPrincipalDraft(target, 'attributes', user);
  const plan = buildPrincipalPlan({ ...draft, note: '研究用途' }, user);
  assert.deepEqual(plan.command, { updateUser: 'alice', customData: { ...user.customData as object, description: '研究用途' } });
});

const libraryGroup = (role: string, db = 'admin'): PrincipalGroup => ({ ...group, db, role });
const selectedUser = { database: 'admin', user: 'alice' };
const memberEdit: MembershipEdit = { targets: [selectedUser], add: [], remove: [] };
const directory = (...groups: PrincipalGroup[]) => new Map(groups.map(g => [groupSelector(g), g]));
const readers = libraryGroup('readers'), editors = libraryGroup('editors'), analysts = libraryGroup('analysts');
const readerRole = { db: readers.db, role: readers.role }, editorRole = { db: editors.db, role: editors.role };

test('单个账号在五个分组中直接加入一个，间接继承、内置角色和历史资料均不计入', () => {
  const groups = directory(group, readers, editors, analysts, libraryGroup('reviewers'));
  const accounts = indexAccounts([{ ...user, roles: [direct, readerRole], inheritedRoles: [readerRole, editorRole] }]);
  const choices = membershipChoices(accounts, memberEdit, 'admin', groups)!;
  assert.deepEqual(choices.add.options.map(item => item.group.role), [group.role, 'editors', 'analysts', 'reviewers']);
  assert.deepEqual(choices.remove.options, [{ group: readers, count: 1 }]);
  const pending = membershipChoices(accounts, { ...memberEdit, add: [editorRole], remove: [readerRole] }, 'admin', groups)!;
  assert.equal(pending.add.options.length, 3);
  assert.equal(pending.remove.options.length, 0);
  assert.equal(pending.remove.empty, '已选择全部可用分组');
  assert.deepEqual(membershipChoices(accounts, memberEdit, 'admin', groups), choices);
});

test('区分全部加入、尚未加入、无分组、无授权信息和目标丢失', () => {
  const accounts = indexAccounts([{ ...user, roles: [readerRole] }]);
  const all = membershipChoices(accounts, memberEdit, 'admin', directory(readers))!;
  assert.equal(all.add.options.length, 0);
  assert.equal(all.add.empty, '已加入本库全部分组');
  const none = membershipChoices(accounts, memberEdit, 'admin', directory(editors))!;
  assert.equal(none.remove.options.length, 0);
  assert.equal(none.remove.empty, '本库没有可移出的分组');
  const empty = membershipChoices(accounts, memberEdit, 'empty', directory())!;
  assert.equal(empty.add.empty, '本库暂无用途分组');
  assert.equal(empty.remove.empty, empty.add.empty);
  const incomplete = membershipChoices(accounts, memberEdit, 'admin',
    directory({ ...editors, permissions_complete: false }))!;
  assert.equal(incomplete.add.options.length, 0);
  assert.match(incomplete.add.empty, /完整权限/);
  assert.equal(membershipChoices(indexAccounts([]), memberEdit, 'admin', directory(readers)), undefined);
  const restricted = membershipChoices(accounts, memberEdit, 'admin', directory({ ...readers, member_count: null }))!;
  assert.equal(restricted.remove.options[0].count, 1);
});

test('批量操作统计实际影响人数，部分加入的组只允许选择一个方向', () => {
  const accounts = indexAccounts([
    { ...user, roles: [readerRole, editorRole, editorRole] },
    { ...user, db: 'external', roles: [readerRole] },
    { ...user, user: 'bob', roles: [readerRole] },
  ]);
  const targets = [...accounts.values()].map(item => item.target);
  const groups = directory(readers, editors, analysts);
  const edit = { ...memberEdit, targets };
  const choices = membershipChoices(accounts, edit, 'admin', groups)!;
  assert.deepEqual(choices.add.options, [{ group: editors, count: 2 }, { group: analysts, count: 3 }]);
  assert.deepEqual(choices.remove.options, [{ group: readers, count: 3 }, { group: editors, count: 1 }]);
  for (const action of ['add', 'remove'] as const) {
    const selected = membershipChoices(accounts, { ...edit, [action]: [editorRole] }, 'admin', groups)!;
    assert.deepEqual(selected.add.options, [{ group: analysts, count: 3 }]);
    assert.deepEqual(selected.remove.options, [{ group: readers, count: 3 }]);
  }
  const reduced = membershipChoices(accounts, { ...memberEdit, add: [editorRole] }, 'admin', groups)!;
  assert.deepEqual(reduced.add.value, []);
  const removed = membershipChoices(accounts, { ...edit, targets: targets.slice(1), remove: [editorRole] }, 'admin', groups)!;
  assert.deepEqual(removed.remove.value, []);
});

test('角色所属库切换保留跨库选择，重新核对时清除已完成或失效的选择', () => {
  const otherRole = { db: 'orders', role: readers.role };
  const other = libraryGroup(readers.role, 'orders');
  const accounts = indexAccounts([{ ...user, roles: [readerRole] }]);
  const edit = { ...memberEdit, add: [otherRole], remove: [readerRole] };
  for (const local of [readers, other]) {
    const changes = membershipChoices(accounts, edit, local.db, directory(local))!;
    assert.deepEqual(changes.add.value, [otherRole]);
    assert.deepEqual(changes.remove.value, [readerRole]);
  }
  const fresh = indexAccounts([{ ...user, roles: [otherRole] }]);
  const changes = membershipChoices(fresh, edit, 'admin', directory(readers))!;
  assert.deepEqual(changes.add.value, []);
  assert.deepEqual(changes.remove.value, []);
  assert.deepEqual(membershipChoices(accounts, edit, 'orders', directory())!.add.value, []);
});

test('从分组选择账号按认证库区分同名用户，只列出可直接加入或移出的账号', () => {
  const accounts = indexAccounts([
    { ...user, roles: [readerRole] },
    { ...user, db: 'other', roles: [], inheritedRoles: [readerRole] },
  ]);
  const edit = { ...memberEdit, group: readers, targets: [] };
  const add = { ...edit, add: [readerRole] }, remove = { ...edit, remove: [readerRole] };
  assert.deepEqual(memberCandidates(accounts, add).options, [{ database: 'other', user: 'alice' }]);
  assert.deepEqual(memberCandidates(accounts, remove).options, [selectedUser]);
  assert.deepEqual(memberCandidates(accounts, { ...remove, targets: [selectedUser] }).options, []);
  assert.equal(memberCandidates(indexAccounts([{ ...user, roles: [readerRole] }]), add).empty, '所有账号均已加入该分组');
  assert.equal(memberCandidates(indexAccounts([{ ...user, roles: [] }]), remove).empty, '该分组暂无直接成员');
  assert.equal(memberCandidates(indexAccounts([]), add).empty, '当前连接暂无账号');
  const choices = membershipChoices(accounts, add, 'admin', directory(readers))!;
  assert.deepEqual(choices.add.value, [readerRole]);
  assert.equal(choices.remove.empty, '请先选择账号');
});
