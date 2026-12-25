import assert from 'node:assert/strict';
import test from 'node:test';
import { filterText, formQuery, resolvedFilter, visualForm, emptyFilter, type FilterDraft } from '../../src/web/features/documents/filterDraft';
import { ConditionError, emptyCondition } from '../../src/web/features/documents/visualFilter';
import { blankConditions, nativeText, parseNative, toConditions } from '../../src/shared/document-query';
import { sensitiveDraft } from '../../src/web/shared/workspace/draftState';

const target={database:'a',collection:'b'};
test('text can be inspected without reformatting, supported fields preserve BSON and advanced options',()=>{
  const text='{ age: { $gte: {"$numberLong":"9123456789012345678"} } }';
  const draft={...blankConditions,filter:text,sort:'{ age:1 }',projection:'{ name:1 }',skip:17,limit:4};
  const form=visualForm(text);
  assert.equal(filterText(draft.filter),text);
  const visual=formQuery(target,{...draft,filter:form});
  assert.deepEqual(visual,formQuery(target,draft));
  assert.deepEqual(formQuery(target,toConditions(parseNative(nativeText(visual),'a'))),visual);
  assert.deepEqual(resolvedFilter(form),visual.command.filter);
});
test('unsupported documents keep their original expression and an unfinished row cannot become an empty command',()=>{
  const text='{ name: /author/i }';
  assert.throws(()=>visualForm(text),/已保留/);
  assert.equal(filterText(text),text);
  const draft:FilterDraft={...blankConditions,filter:{join:'and',rows:[emptyCondition()]}};
  assert(!emptyFilter(draft.filter));
  assert.throws(()=>formQuery(target,draft),ConditionError);
  assert.throws(()=>filterText(draft.filter),ConditionError);
  assert.throws(()=>resolvedFilter(draft.filter),ConditionError);
  assert(emptyFilter(visualForm('{}')));
});
test('credential field paths in structured rows keep the same private draft protections as text',()=>{
  assert(sensitiveDraft(visualForm('{login:1,"auth.password":"secret"}')));
  assert(!sensitiveDraft(visualForm('{year:2020}')));
});
