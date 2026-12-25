import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { ServiceMessage, ServiceRequest } from '../src/shared/service-control.js';

async function managed(t: TestContext) {
  const root = path.resolve('out/regression');
  await fs.mkdir(root, { recursive: true });
  const dataDir = await fs.mkdtemp(path.join(root, 'shutdown-'));
  const child = fork(new URL('../src/server/managed.ts', import.meta.url), [], {
    execArgv: ['--import', 'tsx'], windowsHide: true,
  });
  const exited = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
    assert.equal(path.dirname(await fs.realpath(dataDir)), await fs.realpath(root));
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  async function ask(message: ServiceRequest) {
    const reply = once(child, 'message', { signal: AbortSignal.timeout(30000) });
    child.send(message);
    return (await reply)[0] as ServiceMessage;
  }
  const ready = await ask({ type: 'start', settings: {
    root: path.resolve('.'), dataDir, configPath: '', frontendDir: path.resolve('src/web'),
    host: '127.0.0.1', port: 0, cookieSecure: false, sessionSeconds: 3600, maxUploadBytes: 1024,
  } });
  assert(ready.type === 'ready');
  async function activity() {
    const result = await ask({ type: 'activity', id: 1 });
    assert(result.type === 'activity');
    return result.requests;
  }
  const idle = net.connect(Number(new URL(ready.url).port), '127.0.0.1');
  t.after(() => { idle.destroy(); });
  await once(idle, 'connect');
  async function shutdown() {
    assert.equal(idle.bytesWritten, 0);
    assert(!idle.destroyed);
    const closed = once(idle, 'close', { signal: AbortSignal.timeout(5000) });
    child.send({ type: 'shutdown' });
    await closed;
  }
  async function expectExit() {
    assert.deepEqual(await Promise.race([exited, delay(5000, 'timeout', { ref: false })]), [0, null]);
  }
  return { ...ready, activity, shutdown, expectExit };
}

test('BUG-024 managed shutdown closes zero-byte and idle HTTP connections without waiting for the client', async t => {
  const service = await managed(t);
  const agent = new http.Agent({ keepAlive: true });
  try {
    const req = http.get(service.url + '/health', { agent });
    const [res] = await once(req, 'response');
    res.resume();
    await once(res, 'end');
    assert.equal(await service.activity(), 0);
    await service.shutdown();
    await service.expectExit();
  } finally { agent.destroy(); }
});

test('BUG-024 managed shutdown preserves an accepted write until the response finishes', async t => {
  const service = await managed(t);
  const body = JSON.stringify({ username: 'local-admin', password: 'test-password-only', setup_token: service.setupToken });
  const req = http.request(service.url + '/api/auth/setup', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
  });
  const response = once(req, 'response');
  req.write(body.slice(0, -1));
  try {
    for (let i = 0; i < 100 && !await service.activity(); i++) await delay(10);
    assert.equal(await service.activity(), 1);
    // Closing the other socket proves shutdown has started before the final byte is sent.
    await service.shutdown();
    req.end(body.slice(-1));
    const [res] = await response;
    assert.equal(res.statusCode, 200);
    res.resume();
    await once(res, 'end');
    assert(res.complete);
    await service.expectExit();
  } finally { req.destroy(); }
});
