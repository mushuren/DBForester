import assert from 'node:assert/strict';
import test from 'node:test';
import { userUri } from '../../src/web/features/principals/userUri.ts';
import { deliveryText, externalReason, checkDelivery, confirmedPassword, deliveryRequest, passwordOutcome, writeClipboard } from '../../src/web/features/principals/uriDelivery.ts';
import { clearReadSession } from '../../src/web/shared/api/api.ts';
import type { Connection } from '../../src/web/shared/types';

const connection: Connection = { id: 'office', name: 'Office', role: 'admin', read_only: true, runtime_revision: 4 };
const target = { connectionId: connection.id, database: 'admin', name: 'reader', kind: 'users' as const };
const password = '  synthetic-@#  ';

test('UX-017 only acknowledges confirmed password changes and verified, non-external creations', () => {
  assert.equal(passwordOutcome({ result:{ok:{$numberDouble:'1.0'}} }), 'succeeded');
  assert.equal(passwordOutcome({ result:{ok:1} }), 'succeeded');
  for (const result of [{}, {ok:0}, {ok:1,writeConcernError:{}}]) assert.equal(passwordOutcome({result}), 'unknown');
  for (const outcome of ['unknown','partial','failed','pending']) {
    assert.equal(passwordOutcome({outcome, result:{ok:1}}),outcome);
  }
  for (const status of ['pending','mismatch','unknown','check_failed','failed','noop']) {
    assert.equal(confirmedPassword(target,'create',status,password),undefined);
    assert.equal(confirmedPassword(target,'reset_password',status,password),undefined);
  }
  assert.equal(confirmedPassword(target,'create','verified',password),password);
  assert.equal(confirmedPassword(target,'reset_password','acknowledged',password),password);
  assert.equal(confirmedPassword(target,'reset_password','verified',password),undefined);
  assert.equal(confirmedPassword(target,'create','acknowledged',password),undefined);
  assert.equal(confirmedPassword({...target,database:'$external'},'create','verified',password),undefined);
  assert.equal(confirmedPassword(target,'create','verified',password,false),undefined);
});

test('UX-017 binds deliveries to an exact user, connection revision and login, even on read-only connections', async t => {
  const request = deliveryRequest(connection,target,'id-1');
  const profile = {scheme:'mongodb',hosts:['db:27017'],warnings:[],runtime_revision:4,options:{}};
  const user = {user:'reader',db:'admin',userId:'id-1',roles:[],inheritedPrivileges:[{resource:{db:'books',collection:''},actions:['find']}]};
  let rows = [user], status = 200;
  const fetch = t.mock.method(globalThis,'fetch',async (path:string, init:RequestInit) => {
    if (path === '/api/connections/office/uri-profile') {
      assert.equal(init.cache,'no-store');
      return Response.json(profile,{status});
    }
    assert.equal(path,'/api/connections/office/execute');
    const { database, command } = JSON.parse(String(init.body));
    assert.equal(database,'admin');
    assert.deepEqual(command.usersInfo,{user:'reader',db:'admin'});
    assert.equal(command.showCredentials,false);
    assert.equal(command.showPrivileges,true);
    return Response.json({result:{users:rows}});
  });
  const read = () => checkDelivery(request, new AbortController().signal);
  const result = await read();
  assert.equal(result.databases.initial,'books');
  assert.equal(fetch.mock.callCount(),2);
  rows = [];
  await assert.rejects(read,/不存在/);
  for (const override of [{userId:'id-2'},{db:'other'},{user:'other'}]) {
    rows = [{...user,...override}];
    await assert.rejects(read,/重新|刷新/);
  }
  rows = [user];
  profile.runtime_revision++;
  await assert.rejects(read,/连接配置/);
  profile.runtime_revision--;
  status = 403;
  await assert.rejects(read,/权限/);
  status = 200;
  clearReadSession();
  await assert.rejects(read,/登录/);
});

test('UX-017 ignores late delivery responses after close and offers manual copy on clipboard refusal', async t => {
  const controller = new AbortController();
  t.mock.method(globalThis,'fetch',async (path:string) => {
    controller.abort();
    return Response.json(path.endsWith('/execute') ? {result:{users:[{user:'reader',db:'admin',roles:[]}]}} :
      {scheme:'mongodb',hosts:['db'],warnings:[],runtime_revision:4,options:{}});
  });
  await assert.rejects(() => checkDelivery(deliveryRequest(connection,target), controller.signal), {name:'AbortError'});
  let written = '';
  assert.equal(await writeClipboard(password,{writeText:async value => {written = value;}}),true);
  assert.equal(written,password);
  assert.equal(await writeClipboard(password,{writeText:async () => {throw new Error('denied');}}),false);
  assert.equal(await writeClipboard(password,undefined),false);
});

test('UX-017 existing users copy a literal template independently of a typed password and temporary address', () => {
  const info = userUri({scheme:'mongodb',hosts:['seed:27017'],options:{replicaSet:'demo'},runtime_revision:4,warnings:[]},
    target,'books','other:27018');
  const template = 'mongodb://reader:<password>@other:27018/books?authSource=admin&replicaSet=demo';
  assert.equal(deliveryText('template', info, ''), template);
  assert.equal(deliveryText('template', info, password), template);
  assert.equal(deliveryText('password', undefined, password), password);
  assert.equal(deliveryText('uri', info, password), template.replace('<password>',encodeURIComponent(password)));
  assert.throws(()=>deliveryText('uri',info,''));
  assert.throws(()=>deliveryText('template',undefined,password));
  assert.throws(()=>deliveryText('uri',undefined,password));
  assert.equal(externalReason({db:'admin',mechanisms:['SCRAM-SHA-256']}),undefined);
  assert.equal(externalReason({db:'admin'}),undefined);
  assert.match(externalReason({db:'$external'})!,/外部/);
  assert.match(externalReason({db:'$external',mechanisms:['MONGODB-X509']})!,/外部/);
});

test('UX-017 an external identity cannot trigger a user or profile request', async t => {
  const fetch=t.mock.method(globalThis, 'fetch',async ()=>{throw Error('unexpected');});
  const request=deliveryRequest(connection,{...target,database:'$external'});
  await assert.rejects(()=>checkDelivery(request,new AbortController().signal),/外部/);
  assert.equal(fetch.mock.callCount(),0);
});

test('UX-017 desktop copies via its local bridge only, never retries a refused copy', async () => {
  let browserWrites = 0;
  const browser = {writeText:async () => {browserWrites++;}};
  let received: string | undefined;
  const native = { copyPrincipalText: async (text:string) => {received = text; return true;} };
  assert(await writeClipboard(password,browser,native));
  assert.equal(received,password);
  assert.equal(await writeClipboard(password,browser,{copyPrincipalText:async()=>false}),false);
  assert.equal(await writeClipboard(password,browser,{copyPrincipalText:async()=>{throw Error('denied');}}),false);
  assert.equal(browserWrites,0);
});
