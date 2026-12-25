import test from 'node:test';
import assert from 'node:assert/strict';
import { DesktopUpdates, desktopUpdateRelease, stableUpdateSource, type UpdateBackend, type UpdateRelease } from '../src/desktop/update-controller.js';
import { desktopUpdateSource, isDesktopUpdateCommand } from '../src/shared/desktop-updates.js';

test('prereleases never build or consume a stable update feed', () => {
  const url = 'https://updates.example.com/windows/';
  for (const version of ['0.1.0-rc.1', '1.2.0-beta.3+test']) {
    assert.equal(stableUpdateSource(version, url), null);
    assert.equal(stableUpdateSource(version, 'http://127.0.0.1:9000', true), null);
  }
  assert.equal(stableUpdateSource('0.1.0', url)?.url, url);
  assert.throws(() => stableUpdateSource('unknown', url));
  assert.throws(() => stableUpdateSource('0.1.0', 'http://updates.example.com'));
});

function fixture(overrides: Partial<UpdateBackend> = {}, approve = true) {
  const calls = { checks: 0, downloads: 0, installs: 0, confirmations: 0 };
  const backend: UpdateBackend = {
    async check() { calls.checks++; return { version: '1.10.0', notes: '<script>not executable</script>' }; },
    async download(progress) { calls.downloads++; progress(50); },
    install() { calls.installs++; }, ...overrides,
  };
  const updates = new DesktopUpdates('1.9.0', backend, async install => {
    calls.confirmations++;
    if (!approve) return false;
    // The normal quit path cancels only active downloads, never waits on itself.
    await updates.cancelDownload();
    install(); return true;
  });
  return { updates, calls };
}
test('only an explicit trusted update source and fixed commands are accepted', () => {
  assert.equal(desktopUpdateSource('  '), null);
  assert.deepEqual(desktopUpdateSource('https://updates.example.com/windows'), { provider: 'generic', url: 'https://updates.example.com/windows/' });
  for (const source of ['file:///tmp', 'javascript:alert(1)', 'http://example.com', 'https://user:pass@example.com', 'https://example.com?token=secret', 'http://127.0.0.1:9000'])
    assert.throws(() => desktopUpdateSource(source));
  assert.equal(desktopUpdateSource('http://127.0.0.1:9000', true)?.url, 'http://127.0.0.1:9000/');
  assert.throws(() => desktopUpdateSource('http://127.0.0.1.example.com', true));
  for (const value of [null, {}, '__proto__', 'https://example.com/update.exe', 'openExternal']) assert.equal(isDesktopUpdateCommand(value), false);
  assert(isDesktopUpdateCommand('check') && isDesktopUpdateCommand('install'));
});
test('unconfigured and unsupported builds never contact an update source', async () => {
  for (const status of ['unconfigured', 'unsupported'] as const) {
    let contacted = false;
    const updates = new DesktopUpdates('0.0.0', { check: async () => { contacted = true; return null; }, download: async () => {}, install() {} }, async () => true, { status });
    for (const command of ['check', 'download', 'install', 'cancel'] as const) await updates.run(command);
    assert.equal(contacted, false); assert.equal(updates.state.status, status);
  }
});
test('checks are single-flight and do not download or install without a choice', async () => {
  let resolve!: (release: UpdateRelease) => void;
  const promise = new Promise<UpdateRelease>(done => { resolve = done; });
  let checks = 0;
  const { updates, calls } = fixture({ check: () => { checks++; return promise; } });
  const first = updates.run('check');
  await updates.run('check'); await updates.run('download'); await updates.run('install');
  assert.equal(updates.state.status, 'checking'); assert.equal(checks, 1);
  resolve({ version: '1.10.0' }); await first;
  assert.equal(updates.state.status, 'available'); assert.equal(calls.downloads + calls.installs, 0);
});
test('stable version comparison rejects downgrade, malformed feeds and pre-releases', async () => {
  for (const [version, expected] of [['1.9.0', 'upToDate'], ['1.8.9', 'upToDate'], ['1.10.0', 'available'], ['2.0.0-rc.1', 'error'], ['bad', 'error']] as const) {
    const { updates } = fixture({ check: async () => ({ version }) });
    await updates.run('check'); assert.equal(updates.state.status, expected);
  }
  const { updates } = fixture({ check: async () => ({ version: '2.0.0', available: false }) });
  await updates.run('check'); assert.equal(updates.state.status, 'upToDate');
  await updates.run('download'); assert.equal(updates.state.status, 'upToDate');
});
test('network failures remain errors and can be retried', async () => {
  let fail = true;
  const { updates } = fixture({ check: async () => { if (fail) throw new Error('private URL'); return { version: '2.0.0' }; } });
  await updates.run('check'); assert.equal(updates.state.status, 'error');
  assert(!updates.state.message?.includes('private')); fail = false;
  await updates.run('check'); assert.equal(updates.state.status, 'available');
});
test('a manifest without installer metadata is an error even when its version is current', async () => {
  for (const input of [null, { version: '1.9.0' }, { version: '1.9.0', files: [] }, { version: '1.9.0', files: [{ url: 'setup.exe' }] }]) {
    const { updates } = fixture({ check: async () => desktopUpdateRelease(input, false) });
    await updates.run('check'); assert.equal(updates.state.status, 'error');
  }
  const notes = '<script>untrusted release text</script>';
  assert.deepEqual(desktopUpdateRelease({ version: '2.0.0', files: [{ url: 'setup.exe', sha512: 'digest' }], releaseNotes: notes }, true),
    { version: '2.0.0', available: true, notes });
  assert.equal(desktopUpdateRelease({ version: '2.0.0', path: 'setup.exe', sha512: 'digest' }, true).version, '2.0.0');
});
test('downloads can be cancelled and retried without offering partial installers', async () => {
  let first = true;
  const { updates, calls } = fixture({ download: async (progress, signal) => {
    progress(25);
    if (first) { first = false; await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })); }
    progress(100);
  } });
  await updates.run('check'); const download = updates.run('download');
  assert.equal(updates.state.progress, 25);
  await updates.run('install'); assert.equal(calls.installs, 0);
  await updates.run('cancel'); await download; assert.equal(updates.state.status, 'available');
  await updates.run('download'); assert.equal(updates.state.status, 'downloaded');
  assert.equal(calls.installs, 0);
  await updates.run('install'); assert.equal(calls.installs, 1);
  await updates.run('install'); assert.equal(calls.installs, 1);
});
test('declining shutdown preserves the ready update and current application', async () => {
  const { updates, calls } = fixture({}, false);
  await updates.run('check'); await updates.run('download'); await updates.run('install');
  assert.equal(updates.state.status, 'downloaded'); assert.equal(calls.installs, 0); assert.equal(calls.confirmations, 1);
});
test('failed integrity checks never make an installer available', async () => {
  const { updates, calls } = fixture({ download: async () => { throw Object.assign(new Error('bad hash'), { code: 'ERR_SHA512_CHECKSUM_MISMATCH' }); } });
  await updates.run('check'); await updates.run('download'); await updates.run('install');
  assert.equal(updates.state.status, 'error'); assert.match(updates.state.message!, /校验失败/); assert.equal(calls.installs, 0);
});
