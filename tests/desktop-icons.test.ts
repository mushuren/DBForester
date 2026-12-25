import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { windowsAppIcon, windowsInstallerOptions } from '../scripts/desktop/windows-installer.js';
import { desktopAppId, packageName, productName } from '../src/shared/brand.js';

test('application identity matches the package name and Windows application ID', async () => {
  const metadata = JSON.parse(await readFile('package.json', 'utf8'));
  assert.equal(metadata.name, packageName);
  assert.equal(packageName, 'dbforester');
  assert.equal(productName, 'DBForester');
  assert.equal(desktopAppId, 'org.dbforester.desktop');
});

test('Web and desktop use the standard and small artwork with a 512px RGBA application icon', async () => {
  const root = 'src/web/public/brand/';
  const [standard, small, png] = await Promise.all([
    readFile(root + 'icon.svg', 'utf8'), readFile(root + 'icon-16.svg', 'utf8'), readFile(root + 'icon.png'),
  ]);
  assert.match(standard, /<svg[^>]*width="512"[^>]*height="512"/);
  assert.match(small, /<svg[^>]*width="16"[^>]*height="16"/);
  assert.notEqual(small.slice(small.indexOf('>')), standard.slice(standard.indexOf('>')));
  assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16), 512);
  assert.equal(png.readUInt32BE(20), 512);
  assert.equal(png[25], 6);
});

test('Windows application, installer and uninstaller share the full set of transparent icon sizes', async () => {
  const nsis = windowsInstallerOptions();
  assert.equal(nsis.artifactName, 'DBForester-${version}-windows-${arch}-Setup.exe');
  assert.equal(nsis.deleteAppDataOnUninstall, false);
  assert.deepEqual(nsis.installerLanguages, ['zh_CN', 'en_US']);
  assert.equal(nsis.installerIcon, windowsAppIcon);
  assert.equal(nsis.uninstallerIcon, windowsAppIcon);
  const icon = await readFile(windowsAppIcon);
  assert.equal(icon.readUInt16LE(2), 1); // ICO directory
  const sizes: number[] = [];
  for (let i = 0; i < icon.readUInt16LE(4); i++) {
    const entry = 6 + i * 16;
    const width = icon[entry] || 256;
    assert.equal(icon[entry + 1] || 256, width);
    const length = icon.readUInt32LE(entry + 8);
    const offset = icon.readUInt32LE(entry + 12);
    const frame = icon.subarray(offset, offset + length);
    assert.equal(frame.length, length);
    assert.equal(frame.toString('hex', 0, 8), '89504e470d0a1a0a');
    assert.equal(frame.readUInt32BE(16), width);
    assert.equal(frame.readUInt32BE(20), width);
    assert.equal(frame[25], 6); // RGBA
    sizes.push(width);
  }
  assert.deepEqual(sizes.sort((a, b) => a - b), [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]);
});
