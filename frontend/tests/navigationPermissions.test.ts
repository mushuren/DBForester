import test from 'node:test';
import assert from 'node:assert/strict';
import { featureDecisions, type PermissionContext } from '../../src/shared/permissions.ts';
import { navigationRestriction } from '../../src/web/shared/workspace/navigationPermissions.ts';
import { overview, sections, systemItems } from '../../src/web/app/navigation.ts';
const context:PermissionContext={role:'reader',read_only:false,status:'confirmed',database:'a',collection:'x',checks:[
  {database:'a',collection:'x',allowed:[]},
]};
const reason=(page:string,c=context)=>navigationRestriction(page,{context:c,operations:featureDecisions(c)});
test('UX-007 only locks pages with no remaining actions, preserving records and recovery',()=>{
  assert.match(reason('principals')!,/连接管理员/);
  assert.match(reason('indexes')!,/listIndexes/);
  for(const page of ['overview','databases','catalog','documents','sessions','tools','cluster','gridfs'])assert(!reason(page));
  for(const status of ['checking','failed','unknown'] as const)assert(!reason('indexes',{...context,status}));
  assert(!reason('indexes',{...context,collection:''}));
  assert(!reason('indexes',{...context,checks:[{...context.checks[0],allowed:['collection/listIndexes']}]}));
  assert(!reason('principals',{...context,read_only:true,role:'admin'}));
  assert(!reason('indexes',{...context,role:'admin',checks:[{...context.checks[0],allowed:['collection/createIndex']}]}));
});

test('UX-006 system navigation keeps settings last for both roles without exposing admin pages',()=>{
  assert.deepEqual(sections.map(s=>s.label),['数据管理','数据迁移','实例运维','高级操作']);
  const pages=[overview,...sections.flatMap(group=>[...group.pages])].map(p=>p.key);
  assert.deepEqual(pages,['overview','databases','documents','indexes','gridfs','tools','principals','cluster','catalog','sessions']);
  const admin=systemItems(true).map(p=>p.key);
  assert.deepEqual(admin,['connections','team','audit','settings']);
  assert.equal(new Set([...pages,...admin]).size,14);
  assert.deepEqual(systemItems(false).map(p=>p.key),['connections','settings']);
});
