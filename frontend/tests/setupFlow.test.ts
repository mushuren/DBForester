import test from 'node:test';
import assert from 'node:assert/strict';
import {checkSetup} from '../../src/web/features/auth/setupFlow.ts';
import {setupPayload} from '../../src/web/features/auth/setupLink.ts';

const form=(n:number)=>({username:'user',password:'x'.repeat(n),confirm_password:'x'.repeat(n)});
const payload=setupPayload(form(12),'setup');
const session={user:{id:'1',username:'user',is_admin:true},csrf_token:'csrf'};
const fail=async(status?:number):Promise<never>=>{throw Object.assign(new Error('interrupted'),{status});};

test('UX-015 applies both password boundaries before submission',()=>{
  for(const n of [11,1025])assert.throws(()=>setupPayload(form(n),'setup'),/12–1024/);
  for(const n of [12,1024])assert.equal(setupPayload(form(n),'setup').password.length,n);
});
test('UX-015 setup reuses the issued session and retrieves CSRF without logging in again',async()=>{
  const calls:string[]=[];
  const result=await checkSetup({
    async create(v){calls.push('setup');assert.deepEqual(v,payload);},
    async status(){assert.fail('no recovery required');},
    async me(){calls.push('me');return session;},
  },payload);
  assert.deepEqual(result,{state:'signed-in',session});
  assert.deepEqual(calls,['setup','me']);
});
test('UX-015 reconcile a competing window or lost response without replaying credentials',async()=>{
  for(const status of [undefined,409,500,408]){
    let attempts=0;
    const create=async()=>{attempts++;return fail(status);};
    const services={create,status:async()=>({initialized:true}),me:async()=>session};
    assert.deepEqual(await checkSetup(services,payload),{state:'signed-in',session});
    assert.equal((await checkSetup({...services,me:()=>fail(401)})).state,'login');
    assert.equal((await checkSetup({...services,me:()=>fail()})).state,'session-unknown');
    assert.equal((await checkSetup({...services,status:()=>fail()})).state,'unknown');
    assert.equal((await checkSetup({...services,status:async()=>({initialized:false})})).state,'not-created');
    assert.equal(attempts,1);
  }
});
test('UX-015 explain rejected setup links and preserve explicit field errors',async()=>{
  for(const status of [403,422,429]){
    await assert.rejects(checkSetup({
      create:()=>fail(status),status:()=>fail(),me:()=>fail(),
    },payload),status===403?/设置链接无效或已过期/:/interrupted/);
  }
});
