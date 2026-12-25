import test from 'node:test';
import assert from 'node:assert/strict';
import {fileLabel,fileType,originNotice,referencedIds,verifyPair} from '../../src/web/features/tools/filePresentation';
import type {ManagedFile} from '../../src/shared/managed-files';
const file:ManagedFile={id:'abcdef123',kind:'copy',purpose:'backup',size:128,created_at:2,name:'backup.archive',
  origin:{connection_id:'test',name:'office',environment:{name:'测试',color:'green'},source_id:'A',database:'books'}};
const connection={id:'test',name:'office',source_id:'B',role:'admin' as const,read_only:false};
test('UX-012 distinguish same-name copies and never infer legacy or restricted origins',()=>{
  assert.match(fileLabel(file),/测试.*office.*books.*abcdef12/);
  assert.equal(fileType(file),'复制 · 备份归档');
  assert.match(originNotice(file,connection),/其他数据来源/);
  assert.equal(originNotice(file,{...connection,source_id:'A'}),'');
  assert.match(originNotice({...file,origin:undefined},connection),/未记录/);
  assert.doesNotMatch(fileLabel({...file,restricted:true}),/office|books/);
  assert.notEqual(fileLabel(file),fileLabel({...file,id:'other-file'}));
});

test('UX-012 confirm actual inputs and validate the selected sharded archive and manifest',()=>{
  assert.deepEqual(referencedIds('a',{manifest_file_id:'b',query_file_id:'c',oplog_file_id:'a',fields_file_id:'d',other:'ignored'}),['a','b','c','d']);
  const archive={...file,origin:{connection_id:'x',job_id:'1',paired:true}};
  const manifest={...archive,id:'m',purpose:'manifest' as const};
  assert.doesNotThrow(()=>verifyPair(archive,manifest));
  assert.throws(()=>verifyPair(archive,{...manifest,origin:{connection_id:'x',job_id:'2',paired:true}}));
  assert.throws(()=>verifyPair(archive,archive));
  assert.throws(()=>verifyPair(manifest,archive));
});
