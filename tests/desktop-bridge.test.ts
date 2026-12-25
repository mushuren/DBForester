import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { documentationLink, trustedDesktopCaller } from '../src/desktop/metadata.js';
import { isDesktopCommand } from '../src/shared/desktop.js';
import { createStartupPage } from '../src/desktop/startup-page.js';

test('startup embeds both icon sizes without a web service and only adds a Windows titlebar on request', () => {
  const icon = Buffer.from('<svg width="512"/>');
  const small = Buffer.from('<svg width="16"/>');
  const page = createStartupPage(icon, small);
  assert(page.includes('<title>DBForester</title>'));
  assert(page.includes('<h1>DBForester</h1>'));
  assert(page.includes('<span>DBForester</span>'));
  assert.deepEqual([...page.matchAll(/<img [^>]*src="data:image\/svg\+xml;base64,([^"]+)"/g)]
    .map(match => Buffer.from(match[1], 'base64')), [small, icon]);
  assert.match(page, /class="startup-icon"[^>]*width="72" height="72"/);
  assert.match(page, /grid-template-rows: 40px 1fr/);
  assert.match(page, /\.startup-titlebar img \{ width: 22px; height: 22px/);
  assert.match(page, /font-size: 13px; font-weight: 600/);
  assert.match(page, /prefers-reduced-motion: reduce/);
  assert.doesNotMatch(createStartupPage(icon), /<header|class="has-titlebar"/);
});

test('desktop external links only open trusted MongoDB documentation', async () => {
  for (const file of ['src/core/tool-data.json', 'src/core/catalog-data.json']) {
    const links = (await readFile(file, 'utf8')).match(/https?:\/\/[^"\s]+/g);
    assert(links?.length);
    for (const url of links) assert.equal(documentationLink(url), url);
  }
  for (const input of ['not a URL', 'file:///tmp/page', 'http://127.0.0.1:9100/',
    'https://other.example/docs/', 'https://www.mongodb.com.example/docs/', 'https://www.mongodb.com/',
    'https://member@www.mongodb.com/docs/', 'https://www.mongodb.com/docs/?private=value',
    'http://www.mongodb.com/docs/', 'https://www.mongodb.com:9443/docs/']) {
    assert.equal(documentationLink(input), null);
  }
});

test('desktop bridge only accepts its own top-level local service page', () => {
  const origin = 'http://127.0.0.1:49152';
  assert(trustedDesktopCaller(5, 5, true, origin + '/#setup_token=private', origin));
  for (const [sender, mainFrame, url] of [
    [6, true, origin], [5, false, origin], [5, true, 'http://127.0.0.1:49153/'],
    [5, true, 'https://example.com/'], [5, true, origin + '.example.com/'],
    [5, true, 'data:text/html,test'], [5, true, 'about:blank'],
  ] as const) assert.equal(trustedDesktopCaller(sender, 5, mainFrame, url, origin), false);
  for (const value of ['executeJavaScript', 'openExternal', 'readFile', '__proto__', {}, null]) assert.equal(isDesktopCommand(value), false);
  assert(isDesktopCommand('quit'));
});
