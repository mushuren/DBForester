import assert from 'node:assert/strict';
import test from 'node:test';
import { createJsonHighlighter, previewRange } from '../../src/web/shared/ui/jsonSyntax';

const oid = '6afaeae006f56e1732784f63';
const format = (data: unknown) => JSON.stringify(data, null, 2);
const kinds = (value: unknown, overview = false) =>
  createJsonHighlighter(format(value), overview ? 'overview' : 'json')()
    .filter(run => run.kind !== 'key' && run.kind !== 'punctuation')
    .map(run => run.kind);

test('JSON highlighting preserves escapes, whitespace, order and the original numeric lexemes', () => {
  const text = ' \r\n{"key\\\"": ["123", "x\\\\", "\\u1234", true,false,null, -1.80e+02, 9007199254740993, "<b>&</b>"]} ';
  const runs = createJsonHighlighter(text)();
  assert.equal(runs.map(s => s.text).join(''), text);
  assert.deepEqual(runs.filter(r => r.kind !== 'punctuation').map(r => r.kind), [
    'key', 'string', 'string', 'string', 'boolean', 'boolean', 'null', 'number', 'number', 'string',
  ]);
  assert.deepEqual(createJsonHighlighter('not JSON: "5"')(), []);
  assert.deepEqual(createJsonHighlighter('{"broken":"unterminated}')(), []);
});

test('only trusted overview fields opt into validated BSON colors', () => {
  const data = {
    hello: { topologyVersion: { processId: { $oid: oid }, counter: { $numberInt: '5' } },
      localTime: { $date: { $numberLong: '1732140000000' } }, name: '5' },
    serverStatus: { connections: { current: { $numberLong: '42' } }, uptime: { $numberDouble: '2.5' } },
  };
  assert.deepEqual(kinds(data), Array(6).fill('string'));
  assert.deepEqual(kinds(data, true), ['oid', 'number', 'date', 'string', 'number', 'number']);
  const lookalikes = {
    hello: { topologyVersion: { processId: { $oid: oid + '0' }, counter: { $numberInt: '2147483648' } },
      localTime: { $date: { $numberLong: '3' }, extra: 'sibling' }, custom: { $oid: oid } },
    'hello.topologyVersion': { processId: { $oid: oid } },
    untrusted: data,
  };
  assert(kinds(lookalikes, true).every(kind => kind === 'string'));
  for (const counter of [{ $numberLong: '9223372036854775808' }, { $numberInt: '3', extra: '1' },
    { $numberLong: '3x' }, { $numberDouble: '3.2' }]) {
    assert(kinds({ hello: { topologyVersion: { counter } } }, true).every(kind => kind === 'string'));
  }
});

test('cutting at any character keeps the same colors as the complete source, including BSON wrappers', () => {
  const text = format({ hello: { topologyVersion: { counter: { $numberLong: '9007199254740993' } },
    localTime: { $date: { $numberLong: '-10' } } }, list: [null, '"a\\b"', false, 123] });
  const render = createJsonHighlighter(text, 'overview');
  const complete = render().flatMap(r => Array<string>(r.text.length).fill(r.kind));
  assert.equal(complete.length, text.length);
  for (let i = 0; i < text.length; i++) {
    assert.deepEqual(render(i, i + 1), [{ text: text[i], kind: complete[i] }]);
  }
  assert.equal(render(8, 110).map(r => r.text).join(''), text.slice(8, 110));
});

test('multi-megabyte values preserve page boundaries across emoji and escaped quotes', () => {
  const text = '{"value":"' + 'a'.repeat(32757) + '😀' + 'b'.repeat(32766) + '\\"' + 'c'.repeat(2_200_000) + '","tail":false}';
  const render = createJsonHighlighter(text);
  let joined = '';
  for (let page = 1; joined.length < text.length; page++) {
    const [from, to] = previewRange(text, page);
    const runs = render(from, to);
    assert.equal(from, joined.length);
    assert(runs.length > 0 && runs.length < 12);
    if (page > 1) assert.equal(runs[0].kind, 'string');
    const part = runs.map(r => r.text).join('');
    assert(!/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(part));
    assert.equal(part, text.slice(from, to));
    joined += part;
  }
  assert.equal(joined, text);
  assert.equal(render(0, 1)[0].text, '{');
  assert.equal(render(text.length - 6, text.length)[0].kind, 'boolean');
});
