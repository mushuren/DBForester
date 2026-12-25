import assert from 'node:assert/strict';
import test from 'node:test';
import { initialOperation, keepSelection, groups } from '../../src/web/features/cluster/operations.ts';
import type { Capabilities, PermissionContext } from '../../src/shared/permissions.ts';
import type { CommandEntry } from '../../src/shared/api-model.ts';

const entries=Object.values(groups).flat().map(op=>{
  const name=Object.keys(op.command)[0];
  const target=name.startsWith('replSet')?'replica_member':name==='listShards'||name.startsWith('balancer')?'mongos':'any';
  return {name,target,status:'supported',category:'cluster',description:'',template:op.command};
}) as CommandEntry[];
function context(topology:Capabilities['topology'], actions:string[]):PermissionContext {
  return {database:'admin',collection:'',role:'admin',read_only:false,status:'confirmed',
    deployment:{topology,commands:entries.map(e=>e.name),transactions:{supported:false},sessions:true,nodes:[],warning:''},
    checks:[{database:'admin',collection:'',allowed:actions.map(a=>'cluster/'+a)}]};
}
const choose=(ctx:PermissionContext)=>Object.keys(initialOperation(ctx,entries,'library').operation.command)[0];
test('UX-006 prefer topology-specific diagnostics without a command execution',()=>{
  const grants=['replSetGetStatus','serverStatus','listShards'];
  assert.equal(choose(context('standalone',grants)),'serverStatus');
  assert.equal(choose(context('replica_set',grants)),'replSetGetStatus');
  assert.equal(choose(context('sharded',grants)),'listShards');
  const direct=context('replica_set', grants);
  direct.deployment!.shard=true;
  assert.equal(choose(direct),'serverStatus');
  const unavailable=context('replica_set',grants);
  delete unavailable.deployment;
  assert.equal(choose(unavailable),'serverStatus');
});
test('UX-006 prefer confirmed read access over unavailable or unsupported operations, never preselect writes',()=>{
  assert.equal(choose(context('standalone',['hostInfo'])),'hostInfo');
  assert.equal(choose(context('replica_set',['serverStatus'])),'serverStatus');
  const ctx=context('sharded',['listShards','serverStatus','hostInfo']);
  ctx.deployment!.commands=['hostInfo'];
  assert.equal(choose(ctx),'hostInfo');
  for(const kind of ['standalone','replica_set','sharded'] as const) {
    for (const key of [undefined,...Object.keys(groups) as (keyof typeof groups)[]]){
      assert.ok(!initialOperation(context(kind,['killop','replSetConfigure']),entries,'library',key).operation.write);
    }
  }
});
test('UX-006 changing target re-evaluates automatic selection and never overwrites an edit',()=>{
  const first={node:'A',group:'diagnostics' as const,label:'服务器状态'};
  assert.ok(keepSelection(first,'A',false));
  assert.ok(!keepSelection(first,'B',false));
  assert.ok(keepSelection({...first,manual:true},'B',false));
  assert.ok(keepSelection(first,'B',true));
  assert.ok(!keepSelection(undefined,'A',false));
});
