import test from 'node:test';
import assert from 'node:assert/strict';
import { autoPreviewDecision, emptyReason, emptyMessage } from '../../src/web/features/documents/previewModel';
import type { Query } from '../../src/shared/document-query';

test('UX-004 reads once only for explicit empty targets with confirmed permission and opt-in', () => {
  const ready={requested:true,idle:true,loaded:true,optedIn:true,type:'collection',permission:'available',revision:'r1'} as const;
  assert.equal(autoPreviewDecision(ready),'read');
  for (const field of ['requested','idle','optedIn'] as const)
    assert.equal(autoPreviewDecision({...ready,[field]:false}),'skip');
  for (const permission of ['denied','unknown','failed','unsupported'] as const)
    assert.equal(autoPreviewDecision({...ready,permission}),'skip');
  for (const type of ['view','timeseries','unknown']) assert.equal(autoPreviewDecision({...ready,type}),'skip');
  for (const field of ['revision','type','loaded'] as const)
    assert.equal(autoPreviewDecision({...ready,[field]:undefined}),'wait');
});

test('UX-004 zero rows only claims empty for a confirmed, exhausted, unfiltered collection read', () => {
  const q:Query={mode:'query',database:'d',collection:'c',command:{find:'c',filter:{}}};
  assert.equal(emptyReason(q,'collection'),'empty');
  assert.equal(emptyMessage[emptyReason(q,'collection')],'当前集合暂无文档');
  assert.equal(emptyReason(q,'unknown'),'noRows');
  assert.equal(emptyReason({...q,command:{...q.command,hint:'sparse'}},'collection'),'noRows');
  assert.equal(emptyReason(q,'view'),'noRows');
  assert.equal(emptyReason(q,'collection',true),'noRows');
  assert.equal(emptyReason({...q,command:{find:'c',filter:{x:2}}},'collection'),'unmatched');
  for (const command of [{find:'c',skip:10},{aggregate:'c',pipeline:[]}])
    assert.equal(emptyReason({...q,command},'collection'),'noRows');
});
