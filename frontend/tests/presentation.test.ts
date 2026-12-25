import test from 'node:test';
import assert from 'node:assert/strict';
import { auditActionLabel,formatDateValue,formatFileSize,resolveDisplayName,statusPresentation } from '../../src/web/shared/ui/presentation.ts';

test('file sizes retain exact bytes and do not round large BSON integers',()=>{
 assert.deepEqual(formatFileSize({$numberInt:'26'}),{text:'26 B',exact:'26 字节'});
 assert.deepEqual(formatFileSize(1536),{text:'1.5 KiB',exact:'1536 字节'});
 assert.deepEqual(formatFileSize({$numberLong:'9007199254740993'}),{text:'9007199254740993 B',exact:'9007199254740993 字节'});
 assert.equal(formatFileSize({$numberDecimal:'2048.0'}).text,'2 KiB');
 assert.equal(formatFileSize({$numberDouble:'2.048e3'}).text,'2 KiB');
 assert.equal(formatFileSize(0).text,'0 B');
 assert.equal(formatFileSize({$numberDecimal:'9.007199254740993e15'}).text,'9007199254740993 B');
 assert.equal(formatFileSize({$numberDecimal:'9.0071992547409911e15'}).text,'{"$numberDecimal":"9.0071992547409911e15"}');
});
test('unknown or invalid file sizes preserve their original representation',()=>{
 for(const value of [-1,{$numberLong:'invalid'},{$numberDecimal:'1.5'},{$numberInt:'4',extra:1}]){
  assert.equal(formatFileSize(value).text,typeof value==='object'?JSON.stringify(value):String(value));
 }
 assert.equal(formatFileSize(null).text,'—');
});
test('canonical and relaxed BSON dates display the same time with a timezone',()=>{
 const iso='2026-12-01T02:03:04.000Z',ms=Date.parse(iso);
 for(const input of [iso,ms,{$date:iso},{$date:{$numberLong:String(ms)}}]){
  const text=formatDateValue(input,'UTC');
  assert.match(text,/2026\/12\/01/);assert.match(text,/02:03:04/);assert.match(text,/UTC/);
 }
 assert.match(formatDateValue({$date:{$numberLong:'-1000'}},'UTC'),/1969\/12\/31/);
});
test('invalid dates never turn into Invalid Date or discard original data',()=>{
 for(const value of [{$date:'bad'},{$date:{$numberLong:'999999999999999999'}},{$date:null},{x:2}]){
  assert.equal(formatDateValue(value),JSON.stringify(value));
 }
 assert.equal(formatDateValue(null),'—');
});
test('identity resolution prefers recorded names and preserves missing IDs',()=>{
 const names=new Map([['current-id','当前名称']]);
 assert.equal(resolveDisplayName('current-id',names),'当前名称');
 assert.equal(resolveDisplayName('current-id',names,'记录名称'),'记录名称');
 assert.equal(resolveDisplayName('removed-id',names),'removed-id');
 assert.equal(resolveDisplayName(null,names),'—');
});
test('known states are translated while unknown states and action IDs remain readable',()=>{
 assert.equal(statusPresentation('succeeded').label,'已完成');
 assert.equal(statusPresentation('needs_recovery').label,'待恢复');
 assert.deepEqual(statusPresentation('future_state'),{label:'future_state',color:'default'});
 assert.equal(statusPresentation(null).label,'—');
 assert.equal(auditActionLabel('member.create'),'添加成员');
 assert.equal(auditActionLabel('tool.mongoexport'),'运行 mongoexport');
 assert.equal(auditActionLabel('listIndexes'),'执行命令');
 assert.equal(auditActionLabel('future.operation'),'future.operation');
});
