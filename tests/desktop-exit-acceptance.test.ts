import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { simulatedUpdateVersion } from '../scripts/verify/desktop-runtime.js';
import { directories } from '../scripts/verify/harness.js';
import { DesktopUpdates } from '../src/desktop/update-controller.js';

test('explicit test binaries work without a local runtime directory', async () => {
  const env = { MONGO_BIN_DIR: 'external server/bin', MONGO_TOOLS_DIR: 'external tools/bin' };
  const binaries = await directories({ env, runtime: path.join(import.meta.filename, '.runtime') });
  assert.deepEqual(binaries, { mongo: env.MONGO_BIN_DIR, tools: env.MONGO_TOOLS_DIR });
});

test('each test binary path prefers its override, then local discovery, then desktop tools', async t => {
  const runtime = await mkdtemp(path.join(tmpdir(), 'desktop exit-'));
  t.after(() => rm(runtime, { recursive: true, force: true }));
  const mongo = path.join(runtime, 'mongodb-test-server', 'bin');
  const tools = path.join(runtime, 'mongodb-database-tools-test', 'bin');
  const desktop = path.join(runtime, 'desktop', 'database-tools', 'bin');
  const fallbackTools = () => desktop;
  await mkdir(desktop, { recursive: true });
  await mkdir(mongo, { recursive: true });
  assert.deepEqual(await directories({ runtime, env: {}, fallbackTools }), { mongo, tools: desktop });
  await assert.rejects(directories({ runtime, env: {} }), /MONGO_TOOLS_DIR/);

  await mkdir(tools, { recursive: true });
  const options = { runtime, fallbackTools };
  assert.deepEqual(await directories({ ...options, env: {} }), { mongo, tools });
  assert.deepEqual(await directories({ ...options, env: { MONGO_BIN_DIR: 'other' } }), { mongo: 'other', tools });
  assert.deepEqual(await directories({ ...options, env: { MONGO_TOOLS_DIR: 'other' } }), { mongo, tools: 'other' });
});

async function checkUpdate(current: string, version: string) {
  const updates = new DesktopUpdates(current, {
    async check() { return { version, available: true }; },
    async download() { assert.fail('unexpected download'); },
    install() { assert.fail('unexpected installation'); },
  }, async () => false);
  await updates.run('check');
  return updates.state;
}

test('desktop exit fixture offers a newer stable release accepted by the update controller', async () => {
  for (const [current, expected] of [
    ['0.0.0', '0.0.1'],
    ['0.1.0-rc.1', '0.1.0'],
    ['1.12.99+build.7', '1.12.100'],
    ['2.3.4-beta.2+build.5', '2.3.4'],
  ]) {
    const version = simulatedUpdateVersion(current);
    assert.equal(version, expected);
    const state = await checkUpdate(current, version);
    assert.equal(state.status, 'available');
    assert.equal(state.version, expected);
  }
  assert.throws(() => simulatedUpdateVersion('invalid'));
});

test('the previous fixed update is ignored on an RC even when the backend reports it available', async () => {
  assert.equal((await checkUpdate('0.1.0-rc.1', '0.0.1')).status, 'upToDate');
});
