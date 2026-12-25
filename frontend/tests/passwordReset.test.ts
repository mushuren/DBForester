import test from 'node:test';
import assert from 'node:assert/strict';
import { runPasswordReset } from '../../src/web/features/auth/passwordReset.ts';

test('password reset sends only updateUser and pwd, ignoring stale role and extra form fields',async()=>{
 const staleForm={name:'dba-user',password:'new-secret',roles:[],extra:{customData:{owner:'changed'},roles:[],pwd:'old-secret'}};
 const calls:Record<string,unknown>[]=[];
 const response=await runPasswordReset(staleForm,async command=>{calls.push(command);return {ok:1};});
 assert.deepEqual(calls,[{updateUser:'dba-user',pwd:'new-secret'}]);
 assert.deepEqual(response,{ok:1});
 assert.deepEqual(staleForm.roles,[]);
});

test('empty password is rejected before the request executor is called',async()=>{
 let requests=0;
 await assert.rejects(runPasswordReset({name:'dba-user',password:''},async()=>{requests++;}),/必须填写新密码/);
 assert.equal(requests,0);
});

test('missing username is rejected before any reset request',async()=>{
 let requests=0;
 await assert.rejects(runPasswordReset({name:'  ',password:'new-secret'},async()=>{requests++;}),/请输入用户名/);
 assert.equal(requests,0);
});

test('password reset preserves execution failures without retrying',async()=>{
 let requests=0;
 const failure=new Error('write result unknown');
 await assert.rejects(runPasswordReset({name:'dba-user',password:'new-secret'},async()=>{requests++;throw failure;}),error=>error===failure);
 assert.equal(requests,1);
});
