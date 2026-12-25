import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { thirdPartyNotices } from '../scripts/licenses.js';

test('distribution includes runtime licenses, supplemental MIT texts and Monaco notices', () => {
  const { packages } = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  const text = thirdPartyNotices(process.cwd(), packages);
  assert(text.startsWith('DBForester — Third-party notices\n'));
  for (const id of ['mongodb', 'react', '@ant-design/icons-svg', 'abstract-logging', 'lazy-val', 'toggle-selection']) {
    assert(text.includes(id + '@' + packages['node_modules/' + id].version + ' ('));
  }
  assert(text.includes('ThirdPartyNotices.txt'));
  assert(text.includes('Ant UED'));
  assert(text.includes('James Sumners'));
  assert(!text.includes('electron-builder@'));
});

test('a dependency mismatch or missing license cannot silently produce a release', () => {
  const react = 'node_modules/react';
  assert.throws(() => thirdPartyNotices('.', { [react]: { version: '0' } }), /npm ci/);
  const version = JSON.parse(readFileSync(react + '/package.json', 'utf8')).version;
  assert.throws(() => thirdPartyNotices('.', { [react]: { version } }), /Missing license/);
  assert.throws(() => thirdPartyNotices('.', { '../package': { version } }), /Invalid package/);
});
