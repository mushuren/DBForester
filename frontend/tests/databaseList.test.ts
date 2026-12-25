import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { databaseRows, DatabaseStatsQueue, formatMetric, initialView } from '../../src/web/features/databases/databaseMetrics';
import { ReadCache, isMetadataPath, mutationAffects } from '../../src/web/shared/api/readCache';

const names = Array.from({ length: 32 }, (_, i) => ({ name: 'db' + (i + 1) }));
const values = { collections: { $numberInt: '1' }, objects: { $numberLong: '0' }, storageSize: 4096, indexSize: 0 };

test('list filters without changing database identifiers, sorts before paging and supports all rows', () => {
  const input = [...names].reverse();
  const page = databaseRows(input, { ...initialView, page: 2 }, new Map());
  assert.equal(page.visible.length, 15);
  assert.equal(page.visible[0].name, 'db16');
  const filtered = databaseRows(input, { ...initialView, page: 2, search: 'DB3' }, new Map());
  assert.equal(filtered.page, 1);
  assert.deepEqual(filtered.visible.map(row => row.name), ['db3', 'db30', 'db31', 'db32']);
  assert.deepEqual(databaseRows([], initialView, new Map()).visible, []);
  assert.equal(databaseRows(input, { ...initialView, pageSize: 0 }, new Map()).visible.length, 32);
  assert.equal(input[0].name, 'db32');
});

test('UX-007 a restricted database never enters the statistics queue, even with cached data',async()=>{
  const sent:string[]=[];
  const cache=new ReadCache(async path=>{sent.push(path);return values;});
  await cache.ensure('scope','/connections/c/databases/restricted/stats');
  sent.length=0;
  const queue=new DatabaseStatsQueue(cache,'scope','c',[{name:'restricted',stats_allowed:false},{name:'ok'}]);
  queue.start(()=>{});
  queue.retry('restricted');
  await tick();
  assert.deepEqual(sent,['/connections/c/databases/ok/stats']);
  assert.equal(queue.results.size,2);
  assert.equal(queue.results.get('restricted')?.restricted,true);
  assert.match(queue.results.get('restricted')!.error!,/dbStats/);
  queue.stop();
});

test('the four running reads prioritize visible rows and stop on leave or refresh', async () => {
  const requests: { path: string; signal: AbortSignal; finish: () => void }[] = [];
  const cache = new ReadCache((path, signal) => new Promise(resolve => {
    requests.push({ path, signal, finish: () => resolve(values) });
  }));
  const queue = new DatabaseStatsQueue(cache, 'scope', 'c', names);
  queue.prioritize(names.slice(15, 30));
  queue.start(() => {});
  await tick();
  assert.deepEqual(requests.map(row => row.path.split('/')[4]), ['db16', 'db17', 'db18', 'db19']);
  queue.prioritize(names.slice(30));
  requests[0].finish();
  await tick();
  assert.equal(requests.length, 5);
  assert.match(requests[4].path, /db31\/stats$/);
  queue.stop();
  for (const request of requests.slice(1)) {
    assert(request.signal.aborted);
    request.finish();
  }
  await tick();
  assert.equal(queue.results.size, 1);
  assert.equal(requests.length, 5);
  const next = new DatabaseStatsQueue(cache, 'scope', 'c', names);
  next.start(() => {});
  await tick();
  cache.invalidate(isMetadataPath, true);
  await tick();
  assert.equal(requests.length, 9);
  assert(requests.slice(5).every(row => row.signal.aborted));
});

test('a failed read stays last in both directions and can be retried without reloading other rows', async () => {
  let calls = 0;
  const cache = new ReadCache(async path => {
    calls++;
    if (path.endsWith('/db1/stats') && calls <= 3) throw new Error('统计超时');
    return { ...values, objects: { $numberLong: path.endsWith('/db2/stats') ? '9007199254740993' : '9007199254740992' } };
  });
  const dbs = names.slice(0, 3);
  const queue = new DatabaseStatsQueue(cache, 'scope', 'c', dbs);
  queue.start(() => {});
  await tick();
  assert.equal(queue.results.get('db1')?.error, '统计超时');
  const orderByCount = (order: 'ascend' | 'descend') =>
    databaseRows(dbs, { ...initialView, sort: 'objects', order, pageSize: 1 }, queue.results);
  assert.deepEqual(orderByCount('ascend').rows.map(row => row.name), ['db3', 'db2', 'db1']);
  assert.deepEqual(orderByCount('descend').rows.map(row => row.name), ['db2', 'db3', 'db1']);
  queue.retry('db1');
  queue.retry('db1');
  await tick();
  assert.equal(calls, 4);
  assert.equal(queue.results.get('db1')?.values?.collections, 1n);
  assert.equal(formatMetric('objects', queue.results.get('db2')?.values?.objects), '9,007,199,254,740,993');
  assert.equal(formatMetric('storageSize', 1572864n), '1.5 MB');
  assert.equal(formatMetric('indexSize', 0n), '0 B');
  assert.equal(formatMetric('storageSize', undefined), '—');
});

test('retry after a failed manual refresh bypasses the previous successful stats within its TTL', async () => {
  let calls = 0;
  const cache = new ReadCache(async () => {
    if (++calls === 2) throw new Error('统计超时');
    return { ...values, objects: calls };
  }, () => 100);
  const visit = () => new DatabaseStatsQueue(cache, 'scope', 'c', names.slice(0, 1));
  const first = visit();
  first.start(() => {});
  await tick();
  assert.equal(first.results.get('db1')?.values?.objects, 1n);
  first.stop();
  cache.invalidate(isMetadataPath, true);
  const refreshed = visit();
  refreshed.start(() => {});
  await tick();
  assert.equal(refreshed.results.get('db1')?.error, '统计超时');
  refreshed.retry('db1');
  await tick();
  assert.equal(refreshed.results.get('db1')?.values?.objects, 3n);
});

test('stats expire after 30 seconds, follow command invalidation and never cross identities', async () => {
  let calls = 0, now = 0;
  const cache = new ReadCache(async () => { calls++; return values; }, () => now);
  async function visit(scope = 'scope') {
    const queue = new DatabaseStatsQueue(cache, scope, 'c', [{ name: '有空格 1' }]);
    queue.start(() => {});
    await tick();
    assert.equal(queue.results.get('有空格 1')?.values?.objects, 0n);
    queue.stop();
  }
  await visit();
  now += 29999;
  await visit();
  assert.equal(calls, 1);
  now++;
  await visit();
  assert.equal(calls, 2);
  await visit('other session');
  assert.equal(calls, 3);
  cache.invalidate(path => mutationAffects('/connections/c/execute', path));
  await visit();
  assert.equal(calls, 4);
});
