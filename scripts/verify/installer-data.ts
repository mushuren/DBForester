import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

// Use the same known-folder layout as the shipping uninstaller. A marker in
// artifacts/ alone would survive even if a broken uninstaller wiped AppData.
export async function installerDataFixture(kind: 'installer' | 'updates' | 'uninstall') {
  assert.equal(process.platform, 'win32');
  const id = kind + '-' + randomUUID().slice(0, 12);
  const productName = 'DBForester QA ' + id;
  const packageName = 'dbforester-' + id;
  const profile = path.join(process.env.APPDATA!, productName);
  const cache = path.join(process.env.LOCALAPPDATA!, packageName + '-updater');
  const marker = (folder: string) => path.join(folder, id + '.txt');

  async function reserve(folder: string) {
    assert([profile, cache].includes(folder));
    // No recursive creation: a pre-existing path is never a fixture.
    await fs.mkdir(folder);
    await fs.writeFile(marker(folder), id, { flag: 'wx' });
  }
  async function verify(folder: string) {
    assert.equal((await fs.lstat(folder)).isSymbolicLink(), false);
    assert.equal(await fs.readFile(marker(folder), 'utf8'), id);
  }
  async function verifyBoth() {
    await verify(profile);
    await verify(cache);
  }
  async function dispose() {
    for (const folder of [profile, cache]) {
      const info = await fs.lstat(folder).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (!info) continue;
      await verify(folder);
      const expected = path.join(await fs.realpath(path.dirname(folder)), path.basename(folder));
      assert.equal(await fs.realpath(folder), expected);
      await fs.rm(folder, { recursive: true, maxRetries: 3 });
    }
  }
  await reserve(profile);
  try { await reserve(cache); }
  catch (error) {
    await fs.unlink(marker(profile));
    await fs.rmdir(profile);
    throw error;
  }
  return { id, productName, packageName, profile, cache, reserve, verify, verifyBoth, dispose };
}
