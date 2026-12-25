import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { principalRead } from '../../src/web/features/principals/principalApi.ts';
import { clearReadSession, post } from '../../src/web/shared/api/api.ts';
import { reads } from '../../src/web/shared/api/queries.ts';

const execute = '/connections/c/execute';
const action = '/connections/c/contexts/id/action';
const collections = '/connections/c/databases/demo/collections';
const scope = 'workspace';

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}

// Keep the toolbar's real GET in flight until the competing POST has settled.
async function pendingList(t: TestContext) {
  const response = deferredResponse();
  const signals: AbortSignal[] = [];
  let reply = async (_init: RequestInit) => Response.json({ result: {} });
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api' + collections) {
      signals.push(init.signal!);
      return response.promise;
    }
    return reply(init);
  });
  const off = reads.subscribe(scope, collections, () => {});
  const first = reads.ensure(scope, collections);
  await Promise.resolve();
  t.after(() => { off(); reads.clear(); });
  return {
    respond(fn: typeof reply) { reply = fn; },
    async check(invalidated: boolean) {
      response.resolve(Response.json({ collections: [{ name: 'books' }] }));
      await first;
      assert.equal(signals.length, 1);
      assert.equal(signals[0].aborted, invalidated);
      const state = reads.snapshot(scope, collections);
      assert.equal(state.invalidated, invalidated);
      assert.deepEqual(state.data, invalidated ? undefined : { collections: [{ name: 'books' }] });
    },
  };
}

test('BUG-023 users, roles and other reads leave a slower collection list intact', async t => {
  const list = await pendingList(t);
  await principalRead('c', 'demo', { usersInfo: 1 });
  await principalRead('c', 'demo', { rolesInfo: 1 });
  for (const command of [{ find: 'books' }, { aggregate: 'books', pipeline: [{ $match: {} }] },
    { explain: { find: 'books' } }, { profile: -1 }, { validate: 'books' }]) {
    await post(execute, { database: 'demo', command });
  }
  await post('/connections/d/execute', { command: { drop: 'books' } });
  await list.check(false);
});

test('BUG-023 aborted, failed and interrupted reads do not cancel the toolbar GET', async t => {
  const list = await pendingList(t);
  const controller = new AbortController();
  list.respond(async init => {
    assert.equal(init.signal, controller.signal);
    controller.abort();
    init.signal!.throwIfAborted();
    throw Error('Expected a cancelled request');
  });
  await assert.rejects(principalRead('c', 'demo', { usersInfo: 1 }, controller.signal), { name: 'AbortError' });
  list.respond(async () => { throw Error('lost response'); });
  await assert.rejects(post(execute, { command: { find: 'books' } }), /lost response/);
  list.respond(async () => Response.json({ outcome: 'unknown' }, { status: 503 }));
  await assert.rejects(post(execute, { command: { rolesInfo: 1 } }));
  await list.check(false);
});

test('BUG-023 context housekeeping and read cursor continuation preserve pending metadata', async t => {
  const list = await pendingList(t);
  await post('/connections/c/contexts', { kind: 'session', database: 'demo' });
  list.respond(async () => Response.json({ cursor_read_only: true, result: { has_more: true } }));
  await post(action, { action: 'next' });
  await post(execute, { context_id: 'id', command: { getMore: 1 } });
  for (const value of ['refresh', 'close_cursor', 'close', 'abort']) await post(action, { action: value });
  await list.check(false);
});

for (const [name, path, body, response] of [
  ['drop', execute, { command: { drop: 'books' } }],
  ['aggregate with $out', execute, { command: { aggregate: 'books', pipeline: [{ $out: 'other' }] } }],
  ['nested $merge', execute, { command: { aggregate: 'books', pipeline: [{ $facet: { a: [{ $merge: 'other' }] } }] } }],
  ['bulkWrite', execute, { command: { bulkWrite: 1 } }],
  ['unknown command', execute, { command: { unknown: 1 } }],
  ['transaction commit', action, { action: 'commit' }],
  ['command commit', execute, { command: { commitTransaction: 1 } }],
  ['write cursor', action, { action: 'next' }, { cursor_read_only: false }],
  ['unknown cursor', action, { action: 'next' }],
  ['principal group', '/connections/c/principal-groups/plans/plan/execute', { command: { find: 'books' } }],
] as const) {
  test('BUG-023 invalidates outdated metadata for ' + name, async t => {
    const list = await pendingList(t);
    list.respond(async () => Response.json(response ?? {}));
    await post(path, body);
    await list.check(true);
  });
}

test('BUG-023 a lost commit response invalidates pending metadata', async t => {
  const list = await pendingList(t);
  list.respond(async () => { throw Error('lost commit'); });
  await assert.rejects(post(action, { action: 'commit' }), /lost commit/);
  await list.check(true);
});

for (const outcome of ['partial', 'unknown']) {
  test('BUG-023 ' + outcome + ' write failure still invalidates metadata', async t => {
    const list = await pendingList(t);
    list.respond(async () => Response.json({ outcome }, { status: 409 }));
    await assert.rejects(post(execute, { command: { insert: 'books' } }));
    await list.check(true);
  });
}

test('BUG-023 a lost write response invalidates metadata, but an old login cannot invalidate the next', async t => {
  const list = await pendingList(t);
  list.respond(async () => { throw Error('offline'); });
  await assert.rejects(post(execute, { command: { insert: 'books' } }), /offline/);
  await list.check(true);
  const late = deferredResponse();
  list.respond(() => late.promise);
  const old = post(execute, { command: { drop: 'books' } });
  clearReadSession();
  list.respond(async () => Response.json({ databases: ['new'] }));
  const databases = '/connections/c/databases';
  await reads.ensure('new', databases);
  late.resolve(Response.json({ result: {} }));
  await assert.rejects(old, { name: 'AbortError' });
  assert.equal(reads.fresh('new', databases), true);
});
