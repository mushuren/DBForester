import assert from 'node:assert/strict';
import test from 'node:test';
import { isRead,authorizeCommand } from '../src/core/policy.js';
import { decode } from '../src/core/serialization.js';
import { AppError } from '../src/core/errors.js';
const connection={name:'target',read_only:false};
test('共享读取规则保留 Profiler、修复验证与聚合写入的授权结果',()=>{
 for(const command of [{find:'orders'},{profile:-1},{validate:'orders'},{aggregate:'orders',pipeline:[{$match:{}}]},{explain:{find:'orders'}},decode({profile:{$numberInt:'-1'}})]){
  assert(isRead(command));
 }
 for(const command of [{profile:1},{validate:'orders',repair:true},{aggregate:'orders',pipeline:[{$merge:'copy'}]},{aggregate:'orders',pipeline:[{$facet:{a:[{$out:'copy'}]}}]}]){
  assert(!isRead(command));
  assert.throws(()=>authorizeCommand('reader',connection,command,'operation'),(e:unknown)=>e instanceof AppError&&[403,409].includes(e.status));
 }
 assert.deepEqual(authorizeCommand('reader',connection,{find:'orders'},'operation'),{name:'find',read:true});
 assert.equal(authorizeCommand('admin',connection,{validate:'orders'},'operation').read,true);
 assert.throws(()=>isRead({explain:{$invalid:1}}),(e:unknown)=>e instanceof AppError&&e.status===422&&e.code==='INVALID_COMMAND');
 assert.throws(()=>authorizeCommand('admin',connection,{find:'orders'},'bad-mode'),(e:unknown)=>e instanceof AppError&&e.status===422&&e.code==='INVALID_MODE');
});
