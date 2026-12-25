import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPrincipalPlan, newPrincipalDraft, previewIsCurrent, principalKey, principalRows, resolveExecutionPlan, roleRefs, verifyPrincipalPlan, type PrincipalIdentity, type PrincipalRecord } from '../../src/web/features/principals/principalModel.ts';
import { allowedActionOptions, makeResource, resourceKind } from '../../src/web/features/principals/principalPrivileges.ts';

test('principal identity distinguishes connections, authentication databases and object kinds', () => {
  const base = { connectionId: 'one', kind: 'users' as const, database: 'admin', name: 'reader' };
  assert.equal(new Set([base, { ...base, connectionId: 'two' }, { ...base, database: 'orders' }, { ...base, kind: 'roles' as const }].map(principalKey)).size, 4);
});
test('malformed lists cannot be displayed as an empty successful result', () => {
  assert.throws(() => principalRows({ ok: 1 }, 'users'), /完整列表/);
  assert.throws(() => principalRows({ users: [{ user: 'same', roles: [] }] }, 'users'), /完整身份/);
  assert.deepEqual(principalRows({ users: [] }, 'users'), []);
});
test('role identity includes database and removes only exact duplicates', () => {
  assert.deepEqual(roleRefs([{ db: 'a', role: 'read' }, { db: 'b', role: 'read' }, { db: 'a', role: 'read' }]), [{ db: 'a', role: 'read' }, { db: 'b', role: 'read' }]);
  assert.throws(() => roleRefs(['read']), /所属库/);
});

const target: PrincipalIdentity = { connectionId: 'one', kind: 'users', database: 'admin', name: 'reader' };
const user: PrincipalRecord = { db: 'admin', user: 'reader', userId: 'stable-id', roles: [{ db: 'orders', role: 'read' }], customData: { owner: 'team', description: 'old note' }, mechanisms: ['SCRAM-SHA-256'] };
test('editing attributes sends only changed attributes and preserves roles', () => {
  const draft = newPrincipalDraft(target, 'attributes', user); draft.note = 'new note';
  const plan = buildPrincipalPlan(draft, user);
  assert.deepEqual(plan.command, { updateUser: 'reader', customData: { owner: 'team', description: 'new note' } });
  assert.equal(verifyPrincipalPlan(plan, { ...user, customData: { owner: 'team', description: 'new note' } }), true);
});
test('grant and revoke are deltas and ignore irrelevant hidden JSON', () => {
  const draft = newPrincipalDraft(target, 'grant', user); draft.roles = [...user.roles, { db: 'billing', role: 'read' }]; draft.extra = 'invalid'; draft.privileges = 'invalid';
  const plan = buildPrincipalPlan(draft, user);
  assert.deepEqual(plan.command, { grantRolesToUser: 'reader', roles: [{ db: 'billing', role: 'read' }] });
  assert.equal(verifyPrincipalPlan(plan, { ...user, roles: draft.roles }), true);
  const revoke = buildPrincipalPlan({ ...draft, action: 'revoke' }, user);
  assert.deepEqual(revoke.command, { revokeRolesFromUser: 'reader', roles: user.roles });
  assert.equal(verifyPrincipalPlan(revoke, { ...user, roles: [{ db: 'other', role: 'read' }] }), true);
});
test('unchanged authorization is a no-op and complete replacement can explicitly remove all roles', () => {
  const draft = newPrincipalDraft(target, 'grant', user); draft.roles = [...user.roles];
  assert.equal(buildPrincipalPlan(draft, user).noChange, true);
  const plan = buildPrincipalPlan({ ...draft, action: 'replace_roles', roles: [] }, user);
  assert.deepEqual(plan.command, { updateUser: 'reader', roles: [] }); assert.equal(plan.noChange, false);
});
test('password and deletion never parse unrelated drafts or replace roles', () => {
  const draft = newPrincipalDraft(target, 'reset_password', user); draft.password = 'test-secret'; draft.extra = '{'; draft.privileges = '{';
  assert.deepEqual(buildPrincipalPlan(draft, user).command, { updateUser: 'reader', pwd: 'test-secret' });
  assert.deepEqual(buildPrincipalPlan({ ...draft, action: 'delete' }, user).command, { dropUser: 'reader' });
  assert.equal(verifyPrincipalPlan(buildPrincipalPlan(draft, user), user), false);
});
test('advanced fields cannot override the target, operation, roles or password', () => {
  for (const key of ['pwd', 'roles', 'updateUser', 'dropUser', 'database', 'privileges', '__proto__']) {
    const draft = newPrincipalDraft(target, 'attributes', user); draft.extra = '{"' + key + '":"changed"}';
    assert.throws(() => buildPrincipalPlan(draft, user), /不能包含/);
  }
});
test('replacement detects concurrent changes while an incremental grant preserves unrelated grants', () => {
  const replace = buildPrincipalPlan(newPrincipalDraft(target, 'replace_roles', user), user);
  const current = { ...user, roles: [...user.roles, { db: 'audit', role: 'read' }] };
  assert.equal(previewIsCurrent(replace, current), false);
  const grant = buildPrincipalPlan({ ...newPrincipalDraft(target, 'grant', user), roles: [{ db: 'billing', role: 'read' }] }, user);
  assert.equal(previewIsCurrent(grant, current), true);
  assert.equal(previewIsCurrent(grant, { ...current, userId: 'replacement-account' }), false);
});
test('attributes compare only replaced fields and reject concurrent changes to those fields', () => {
  const draft = newPrincipalDraft(target, 'attributes', user); draft.note = 'new';
  const plan = buildPrincipalPlan(draft, user);
  assert.equal(previewIsCurrent(plan, { ...user, roles: [] }), true);
  assert.equal(previewIsCurrent(plan, { ...user, customData: { owner: 'someone else' } }), false);
});
test('role edits preserve inheritance and unsupported native resource definitions', () => {
  const targetRole: PrincipalIdentity = { ...target, kind: 'roles', name: 'custom' };
  const row: PrincipalRecord = { db: 'admin', role: 'custom', roles: [{ db: 'admin', role: 'readAnyDatabase' }], privileges: [{ resource: { anyResource: true }, actions: ['anyAction'] }] };
  const draft = newPrincipalDraft(targetRole, 'privileges', row);
  assert.equal(buildPrincipalPlan(draft, row).noChange, true);
  draft.privileges = JSON.stringify([{ resource: { db: 'orders', collection: '' }, actions: ['find'] }]);
  assert.deepEqual(buildPrincipalPlan(draft, row).command, { updateRole: 'custom', privileges: JSON.parse(draft.privileges) });
  assert.throws(() => buildPrincipalPlan(draft, { ...row, isBuiltin: true }), /内置角色/);
});
test('non-admin roles cannot gain cross-database resources or inheritance', () => {
  const roleTarget: PrincipalIdentity = { ...target, kind: 'roles', database: 'orders', name: 'custom' };
  const draft = newPrincipalDraft(roleTarget, 'create'); draft.privileges = '[{"resource":{"cluster":true},"actions":["serverStatus"]}]';
  assert.throws(() => buildPrincipalPlan(draft), /admin/);
  draft.privileges = '[]'; draft.roles = [{ db: 'billing', role: 'read' }];
  assert.throws(() => buildPrincipalPlan(draft), /同库/);
});
test('creation requires an explicit password or external identity and validates duplicates', () => {
  const draft = newPrincipalDraft(target, 'create');
  assert.throws(() => buildPrincipalPlan(draft), /密码/);
  assert.throws(() => buildPrincipalPlan(draft, user), /已存在/);
  const external = { ...draft, target: { ...target, database: '$external' }, authentication: 'external' as const };
  assert.deepEqual(buildPrincipalPlan(external).command, { createUser: 'reader', roles: [] });
});
test('advanced resources and existing actions are preserved when common choices do not cover them', () => {
  assert.equal(resourceKind({ anyResource: true }), 'advanced');
  assert.equal(resourceKind({ db: 'orders', collection: '', unexpected: true }), 'advanced');
  assert.equal(resourceKind({ cluster: true }), 'cluster');
  const actions = allowedActionOptions('database', ['futureAction', 'find']).flatMap(group => group.options.map(option => option.value));
  assert.ok(actions.includes('futureAction')); assert.equal(actions.filter(action => action === 'find').length, 1);
});
test('resource scopes keep database-wide, collection-specific and cross-database permissions distinct', () => {
  assert.deepEqual(makeResource('database', 'orders'), { db: 'orders', collection: '' });
  assert.deepEqual(makeResource('collection', 'orders', 'items'), { db: 'orders', collection: 'items' });
  assert.deepEqual(makeResource('matching', 'orders', 'items'), { db: '', collection: 'items' });
  assert.deepEqual(makeResource('all', 'orders'), { db: '', collection: '' });
  assert.deepEqual(makeResource('cluster', 'orders'), { cluster: true });
});
test('an unfinished collection/database choice cannot silently become a wider authorization', () => {
  const resource = makeResource('collection', 'orders');
  assert.equal(resourceKind(resource), 'collection'); assert.equal(resource.collection, null);
  const draft = newPrincipalDraft({ ...target, kind: 'roles', name: 'new_role' }, 'create');
  draft.privileges = JSON.stringify([{ resource, actions: ['find'] }]);
  assert.throws(() => buildPrincipalPlan(draft), /集合名称/);
  assert.equal(resourceKind(makeResource('database', '')), 'database');
});

test('readback accepts MongoDB merging permissions on the same resource without dropping differences', () => {
  const roleTarget: PrincipalIdentity = { ...target, kind: 'roles', name: 'custom' };
  const resource = { db: 'orders', collection: 'items' };
  const split = [{ resource, actions: ['insert'] }, { resource, actions: ['find', 'find'] }];
  const merged = [{ resource, actions: ['find', 'insert'] }];
  const before: PrincipalRecord = { db: 'admin', role: 'custom', roles: [], privileges: [] };
  const draft = { ...newPrincipalDraft(roleTarget, 'privileges', before), privileges: JSON.stringify(split) };
  const plan = buildPrincipalPlan(draft, before);
  assert.equal(verifyPrincipalPlan(plan, { ...before, privileges: merged }), true);
  assert.equal(verifyPrincipalPlan(plan, { ...before, privileges: [{ resource, actions: ['find'] }] }), false);
  assert.equal(buildPrincipalPlan(draft, { ...before, privileges: merged }).noChange, true);
  assert.equal(previewIsCurrent({ ...plan, before: { ...before, privileges: split } }, { ...before, privileges: merged }), true);
});

test('role authentication restrictions round-trip without importing inherited restrictions', () => {
  const roleTarget: PrincipalIdentity = { ...target, kind: 'roles', name: 'restricted' };
  const restriction = [{ clientSource: ['127.0.0.1'] }];
  const row: PrincipalRecord = { db: 'admin', role: 'restricted', roles: [], authenticationRestrictions: [restriction], inheritedAuthenticationRestrictions: [restriction, [{ serverAddress: ['127.0.0.1'] }]] };
  const draft = newPrincipalDraft(roleTarget, 'attributes', row);
  assert.deepEqual(JSON.parse(draft.extra), { authenticationRestrictions: restriction });
  assert.equal(buildPrincipalPlan(draft, row).noChange, true);
  const before = { ...row, authenticationRestrictions: [] };
  const plan = buildPrincipalPlan(draft, before);
  assert.deepEqual(plan.command, { updateRole: 'restricted', authenticationRestrictions: restriction });
  assert.equal(verifyPrincipalPlan(plan, row), true);
  assert.equal(verifyPrincipalPlan(plan, { ...row, authenticationRestrictions: [[{ clientSource: ['10.0.0.0/8'] }]] }), false);
  assert.throws(() => buildPrincipalPlan({ ...draft, extra: JSON.stringify({ authenticationRestrictions: [restriction] }) }, row), /一层数组/);
});

test('execution never expands the role delta after the user reviews it', () => {
  const addition = { db: 'billing', role: 'read' };
  const draft = { ...newPrincipalDraft(target, 'grant', user), roles: [...user.roles, addition] };
  const plan = buildPrincipalPlan(draft, user);
  const fresh = { ...user, roles: [] };
  assert.deepEqual(resolveExecutionPlan(plan, draft, fresh).command.roles, [addition]);
  const revoke = { ...draft, action: 'revoke' as const };
  const revokePlan = buildPrincipalPlan(revoke, user);
  assert.deepEqual(resolveExecutionPlan(revokePlan, revoke, { ...user, roles: draft.roles }).command.roles, user.roles);
  assert.equal(resolveExecutionPlan(plan, draft, { ...user, roles: draft.roles }).noChange, true);
  const noopDraft = { ...draft, roles: user.roles };
  assert.throws(() => resolveExecutionPlan(buildPrincipalPlan(noopDraft, user), noopDraft, fresh), /重新预览/);
});
