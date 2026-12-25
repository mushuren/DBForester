import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultPreferences } from '../../src/shared/workbench-preferences';
import { editorBounds, fitHeight, screenSize, withPreference } from '../../src/web/features/documents/layoutModel';

test('query layout is independent per screen and mode and respects the available viewport', () => {
  assert.deepEqual([390,720,1000,1024,1366].map(screenSize), ['narrow','narrow','compact','compact','wide']);
  assert.equal(fitHeight(900,560),314);
  assert.equal(fitHeight(140,200),editorBounds(200).min);
  const layout = {mode:'query',screen:'wide',collapsed:true,height:218} as const;
  let value = withPreference(defaultPreferences,{layout});
  value = withPreference(value,{layout:{...layout, mode:'native'}});
  value = withPreference(value,{layout:{...layout, screen:'compact'}});
  value = withPreference(value,{layout:{...layout, height:null, collapsed:false}});
  assert.deepEqual(value.layouts.map(item=>item.height),[218,218,null]);
  assert.equal(defaultPreferences.layouts.length,0);
});

test('a late preference response for a different query source cannot enable document reads', () => {
  const change = {autoPreview:true, connection_id:'a', source:'first'};
  assert.equal(withPreference({...defaultPreferences,source:'second'},change).autoPreview,false);
  assert.equal(withPreference({...defaultPreferences,source:'first'},change).autoPreview,true);
});
