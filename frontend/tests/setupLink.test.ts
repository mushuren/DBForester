import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptResetResult, clearSetupToken, consumeSetupLink, resetConfirmation, resetPayload, setupPayload, setupTokenStorageKey } from '../../src/web/features/auth/setupLink.ts';

function browser(hash = '') {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  const location = { hash, pathname: '/admin/', search: '?view=home' };
  const replacements: unknown[] = [];
  const history = { replaceState: (_data: unknown, _unused: string, url?: string | URL | null) => {
    replacements.push(url); location.hash = '';
  } };
  return { storage, location, history, values, replacements };
}

test('setup link consumes the fragment, preserves path/query and survives same-tab reload', () => {
  const b = browser('#setup_token=secret%2Bvalue');
  assert.equal(consumeSetupLink(b.location, b.history, b.storage), 'secret+value');
  assert.deepEqual(b.replacements, ['/admin/?view=home']);
  assert.equal(b.values.get(setupTokenStorageKey), 'secret+value');
  assert.equal(consumeSetupLink(b.location, b.history, b.storage), 'secret+value');
  assert.equal(b.replacements.length, 1);
});

test('a fresh tab and ordinary URL do not acquire another tab setup credential', () => {
  const first = browser('#setup_token=secret');
  consumeSetupLink(first.location, first.history, first.storage);
  const second = browser();
  assert.equal(consumeSetupLink(second.location, second.history, second.storage), null);
});

test('completed setup clears the saved credential for subsequent login', () => {
  const b = browser('#setup_token=secret');
  consumeSetupLink(b.location, b.history, b.storage);
  clearSetupToken(b.storage);
  assert.equal(consumeSetupLink(b.location, b.history, b.storage), null);
});

test('empty, duplicate or oversized tokens remove the fragment and invalidate any old credential', () => {
  for (const fragment of ['#setup_token=', '#setup_token=one&setup_token=two', '#setup_token=' + 'x'.repeat(257)]) {
    const b = browser(fragment);
    b.storage.setItem(setupTokenStorageKey, 'stale');
    assert.equal(consumeSetupLink(b.location, b.history, b.storage), null);
    assert.equal(b.location.hash, '');
    assert.equal(b.storage.getItem(setupTokenStorageKey), null);
  }
});

test('storage denial keeps the current-page credential and still removes the fragment', () => {
  const b = browser('#setup_token=secret');
  const unavailable = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => { throw new Error('denied'); } };
  assert.equal(consumeSetupLink(b.location, b.history, unavailable), 'secret');
  assert.equal(b.location.hash, '');
  assert.doesNotThrow(() => clearSetupToken(unavailable));
});

test('setup submits the original wire format without confirmation or extra form fields', () => {
  const form = { username: '  admin  ', password: 'long-password-123', confirm_password: 'long-password-123', unexpected: 'ignored' };
  assert.deepEqual(setupPayload(form, 'secret'), { username: 'admin', password: 'long-password-123', setup_token: 'secret' });
});

test('setup requires a startup-link credential and matching confirmation', () => {
  const form = { username: 'admin', password: 'long-password-123', confirm_password: 'different' };
  assert.throws(() => setupPayload(form, null), /首次设置链接/);
  assert.throws(() => setupPayload(form, 'secret'), /不一致/);
  assert.throws(() => setupPayload({ username: 'admin', password: 'short', confirm_password: 'short' }, 'secret'), /12/);
});

test('reset requires a challenge and the exact confirmation without trimming or a previous password', () => {
  assert.deepEqual(resetPayload('short-lived-challenge', resetConfirmation), {
    challenge: 'short-lived-challenge', confirmation: 'RESET DBForester',
  });
  for (const challenge of [null, undefined, '', 'x'.repeat(257), { token: 'not-a-string' }]) {
    assert.throws(() => resetPayload(challenge, resetConfirmation), /重新获取/);
  }
  for (const phrase of ['', '重置 DBForester', resetConfirmation + ' ', ' ' + resetConfirmation, 'reset dbforester']) {
    assert.throws(() => resetPayload('challenge', phrase), /确认文字/);
  }
});

test('a completed reset replaces the current tab setup credential and survives reload without a URL token', () => {
  const b = browser();
  b.storage.setItem(setupTokenStorageKey, 'old-setup-token');
  const token = acceptResetResult({ initialized: false, setup_token: 'new-setup-token' }, b.storage);
  assert.equal(token, 'new-setup-token');
  assert.equal(consumeSetupLink(b.location, b.history, b.storage), 'new-setup-token');
  assert.equal(b.location.hash, '');
  assert.deepEqual(b.replacements, []);
  assert.equal(consumeSetupLink(browser().location, browser().history, browser().storage), null);
  clearSetupToken(b.storage);
  assert.equal(b.storage.getItem(setupTokenStorageKey), null);
});

test('a failed or malformed reset response cannot replace the current setup credential', () => {
  for (const response of [null, {}, { initialized: true, setup_token: 'new' },
    { initialized: false }, { initialized: false, setup_token: '' },
    { initialized: false, setup_token: 'x'.repeat(257) }, { initialized: false, setup_token: 123 },
    { detail: 'Worker has an active task' }]) {
    const b = browser();
    b.storage.setItem(setupTokenStorageKey, 'prior');
    assert.throws(() => acceptResetResult(response, b.storage), /未收到完整的重置结果/);
    assert.equal(b.storage.getItem(setupTokenStorageKey), 'prior');
  }
});

test('reset retains a usable in-memory setup credential when browser storage is disabled', () => {
  const unavailable = {
    getItem: () => { throw new Error('denied'); },
    setItem: () => { throw new Error('denied'); },
    removeItem: () => { throw new Error('denied'); },
  };
  const token = acceptResetResult({ initialized: false, setup_token: 'reset-credential' }, unavailable);
  assert.equal(setupPayload({ username: 'new-admin', password: 'new-password-123', confirm_password: 'new-password-123' }, token).setup_token, token);
});
