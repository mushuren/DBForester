import assert from 'node:assert/strict';
import test from 'node:test';
import { nameSuggestions } from '../../src/web/shared/ui/resourceNames';
import { initialResourceSelection, resourceSelection } from '../../src/web/app/resourceSelection';

test('suggestions rank full, prefix and substring matches stably', () => {
  assert.deepEqual(nameSuggestions(['第一', '一号', '第一号', '一', '一二', '一'], '一').map(x => x.value), ['一', '一号', '一二', '第一', '第一号']);
  assert.deepEqual(nameSuggestions(['21004', '10040', '1004', '31004'], '1004').map(x => x.value), ['1004', '10040', '21004', '31004']);
});
test('unlisted literal input is first; case and spaces are preserved', () => {
  assert.deepEqual(nameSuggestions(['一号', '第一'], '一')[0], { value: '一', label: '使用输入值：一' });
  assert.deepEqual(nameSuggestions(['Case', 'case'], ' Case ')[0], { value: ' Case ', label: '使用输入值： Case ' });
  assert.deepEqual(nameSuggestions(['ADMIN', 'admin'], 'Admin').map(x => x.value), ['Admin', 'ADMIN', 'admin']);
  assert.deepEqual(nameSuggestions(['b', 'a', 'b'], '').map(x => x.value), ['b', 'a']);
});
test('connection defaults prefer admin, then first result, then admin without results', () => {
  for (const [names, expected] of [[['other', 'admin'], 'admin'], [['other', 'last'], 'other'], [[], 'admin']] as const) {
    const selected = resourceSelection(initialResourceSelection, { type: 'initialize', names: [...names] });
    assert.equal(selected.database, expected); assert.equal(selected.collection, '');
    assert.equal(resourceSelection(selected, { type: 'initialize', names: ['later'] }), selected);
  }
});
test('editing before metadata arrives prevents automatic overwrite', () => {
  const edited = resourceSelection(initialResourceSelection, { type: 'edit' });
  assert.equal(resourceSelection(edited, { type: 'initialize', names: ['late'] }), edited);
});
test('manual names survive refresh, empty metadata and repeated database confirmation', () => {
  let selected = resourceSelection(initialResourceSelection, { type: 'database', value: ' Custom ' });
  selected = resourceSelection(selected, { type: 'collection', value: '一' });
  assert.equal(resourceSelection(selected, { type: 'initialize', names: [] }), selected);
  assert.deepEqual(resourceSelection(selected, { type: 'database', value: ' Custom ' }), selected);
  assert.deepEqual(resourceSelection(selected, { type: 'database', value: '' }), selected);
  assert.equal(resourceSelection(selected, { type: 'database', value: 'custom' }).collection, '');
  assert.equal(resourceSelection(selected, { type: 'collection', value: '' }).collection, '');
  assert.deepEqual(resourceSelection(selected, { type: 'reset' }), initialResourceSelection);
});
