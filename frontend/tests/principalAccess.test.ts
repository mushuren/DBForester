import assert from 'node:assert/strict';
import test from 'node:test';
import { blocked, decide, relatedTargets, type PermissionContext } from '../../src/shared/permissions.ts';
import { principalRule, groupInventory, allUsersRule } from '../../src/shared/principal-permissions.ts';
import { groupAccess, principalAccess } from '../../src/web/features/principals/principalAccess.ts';

const owner:PermissionContext={database:'library',collection:'',role:'admin',read_only:false,status:'confirmed',
  checks:[{database:'library',collection:'',allowed:['viewRole','viewUser','changePassword','createRole','createUser','grantRole','revokeRole','dropUser'].map(a=>'database/'+a)},
    {database:'admin',collection:'',allowed:[]}]};
const target={connectionId:'x',database:'library',name:'person',kind:'users' as const};

test('UX-007 per-database userAdmin can manage its own users without global inventory',()=>{
  for(const action of ['create','delete','reset_password'] as const)assert(!blocked(decide(owner,principalAccess(target,action))));
  assert.match(blocked(decide(owner,allUsersRule))!,/viewUser（集群）/);
  assert(!blocked(decide(owner,groupInventory('library'))));
  assert(!blocked(decide(owner,groupAccess('create','library'))));
  assert.match(blocked(decide(owner,groupInventory('admin')))!,/viewRole（admin）/);
  assert.match(blocked(decide(owner,groupAccess('delete','library')))!,/viewUser/);
  assert(!blocked(decide(owner,principalRule('library',{grantRolesToUser:'person',roles:['read']}))));
  assert.match(blocked(decide(owner,principalRule('library',{updateUser:'person',roles:[]})))!,/revokeRole（所有数据库）/);
  assert.match(blocked(decide(owner,principalRule('library',{updateRole:'custom',privileges:[]})))!,/revokeRole/);
  const custom=principalRule('library',{createUser:'another',roles:[{db:'admin',role:'someRole'}]});
  assert.deepEqual(relatedTargets(owner,custom),[{database:'admin',collection:''}]);
  assert.match(blocked(decide(owner,custom))!,/grantRole（admin）/);
  assert.equal(decide(owner,principalRule('library',{usersInfo:'self'})).state,'unknown');
});

test('UX-007 group operations check admin roles and all member databases independently',()=>{
  const context={...owner,checks:[{...owner.checks[0],allowed:[...owner.checks[0].allowed,'cluster/viewUser','all/revokeRole']},
    {database:'admin',collection:'',allowed:['database/viewRole','database/dropRole']}]};
  assert(!blocked(decide(context,groupInventory('admin'))));
  assert(!blocked(decide(context,groupAccess('delete','admin'))));
  const local = { db: 'library', role: 'project' }, global = { ...local, db: 'admin' };
  for (const change of [{ add: [local] }, { remove: [local] }])
    assert(!blocked(decide(owner,groupAccess('members','library',{ users: ['library'], ...change }))));
  assert.match(blocked(decide(context,groupAccess('members','admin',{ users: ['library'], add:[global] })))!,/grantRole（admin）/);
  assert.match(blocked(decide(context,groupAccess('create','admin')))!,/createRole/);
  assert.equal(decide({...context,read_only:true},groupAccess('delete','admin')).state,'readonly');
  assert.equal(decide({...context,role:'editor'},groupInventory('admin')).state,'denied');
  const command={grantPrivilegesToRole:'test',privileges:[{resource:{cluster:true},actions:['serverStatus']}]};
  assert.match(blocked(decide(context,principalRule('admin',command)))!,/grantRole（admin）/);
});
