import { productName } from '../src/shared/brand.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

interface LockEntry {
  version: string;
  dev?: boolean;
  optional?: boolean;
  license?: string;
}

const supplements = new Map([
  ['@ant-design/icons-svg@4.6.0', 'icons-svg.txt'],
  ['abstract-logging@2.0.1', 'mit.txt'],
  ['lazy-val@1.0.5', 'mit.txt'],
  ['toggle-selection@1.0.6', 'mit.txt'],
]);

const read = (file: string) => readFileSync(file, 'utf8');

// Include the complete production graph, plus Vite's injected module preload helper.
export function thirdPartyNotices(root: string, packages: Record<string, LockEntry>): string {
  const notices = new Map<string, Set<string>>();
  function include(id: string, file: string) {
    const body = read(file).trim();
    assert(body, 'Empty license: ' + file);
    const names = notices.get(body) ?? new Set<string>();
    names.add(id);
    notices.set(body, names);
  }
  for (const location of Object.keys(packages).sort()) {
    const entry = packages[location];
    if (!location || (entry.dev && location !== 'node_modules/vite')) continue;
    const directory = path.resolve(root, location);
    assert(directory.startsWith(path.resolve(root, 'node_modules') + path.sep), 'Invalid package location');
    const manifest = path.join(directory, 'package.json');
    if (entry.optional && !existsSync(manifest)) continue;
    const { name, version } = JSON.parse(read(manifest));
    const id = name + '@' + version;
    assert.equal(version, entry.version, 'Run npm ci before building: ' + name);
    assert(entry.license, 'Missing license identifier: ' + id);
    const label = id + ' (' + entry.license + ')';
    const files = readdirSync(directory).sort();
    const licenses = files.filter(f => /^(?:licen[cs]e|copying)(?:[-.].*)?$/i.test(f));
    if (!licenses.length) {
      const source = supplements.get(id);
      assert(source && entry.license === 'MIT', 'Review missing license: ' + id);
      include(label, path.join(root, 'assets/licenses', source));
    }
    for (const file of licenses) include(label, path.join(directory, file));
    for (const file of files.filter(f => /^(?:third[-_ ]?party[-_ ]?)?notices?(?:[.-].*)?$/i.test(f))) {
      include(label + ' / ' + file, path.join(directory, file));
    }
  }
  return [`${productName} — Third-party notices`,
    ...Array.from(notices, ([text, names]) => [...names].sort().join('\n') + '\n\n' + text),
  ].join('\n\n' + '-'.repeat(72) + '\n\n') + '\n';
}

function distribute(check: boolean) {
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(JSON.parse(read('package.json')).license, 'Apache-2.0');
  assert.equal(lock.packages[''].license, 'Apache-2.0');
  const license = read('LICENSE');
  assert.equal(createHash('sha256').update(license).digest('hex'),
    'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30');
  const notice = read('NOTICE');
  assert(notice.includes(`Copyright 2026 ${productName} contributors`));
  const files = {
    'LICENSE.txt': license,
    'NOTICE.txt': notice,
    'THIRD-PARTY-NOTICES.txt': thirdPartyNotices(process.cwd(), lock.packages),
  };
  const output = 'dist/web/licenses';
  if (!check) mkdirSync(output, { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    const target = path.join(output, file);
    if (check) assert(read(target) === text, 'Missing or outdated license: ' + target);
    else writeFileSync(target, text);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  distribute(process.argv.includes('--check'));
}
