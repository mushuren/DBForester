import assert from 'node:assert/strict';
import test from 'node:test';
import { blocked, decide, relatedTargets, type PermissionContext, type Capabilities } from '../../src/shared/permissions.ts';
import { gridRules, toolRule } from '../../src/shared/tool-permissions.ts';

const base: PermissionContext={
  role:'admin',read_only:false,status:'confirmed',database:'books',collection:'art.files',
  checks:[
    {database:'books',collection:'art.files',allowed:['collection/find','collection/insert','collection/remove']},
    {database:'books',collection:'art.chunks',allowed:['collection/insert']},
  ],
};
test('GridFS checks the loaded bucket, distinguishes a listing from a download, and requires both writes',()=>{
  const grid=gridRules('books','art');
  assert.equal(decide(base,grid.list).state,'available');
  assert.match(blocked(decide(base,grid.download))!,/find.*art.chunks/);
  assert.equal(decide({...base,role:'editor'},grid.upload).state,'available');
  assert.match(blocked(decide(base,grid.remove))!,/remove.*art.chunks/);
  assert.equal(decide({...base,role:'reader'},grid.upload).state,'denied');
  assert.equal(decide({...base,read_only:true},grid.upload).state,'readonly');
  assert.match(blocked(decide(base,gridRules('books','art',true).upload))!,/listIndexes/);
  assert.equal(decide(base,gridRules('books','other').list).state,'unknown');
});
test('Task controls distinguish application membership from target access and readonly protection',()=>{
  const task=(tool:string,options={})=>toolRule(tool,'books','art.files',options);
  assert.equal(decide({...base,role:'editor'},task('bsondump')).state,'denied');
  assert.equal(decide({...base,read_only:true},task('bsondump')).state,'available');
  assert.match(blocked(decide(base,task('mongoexport')))!,/listCollections/);
  assert.equal(decide({...base,checks:[{...base.checks[0],allowed:['collection/find','database/listCollections']}]},
    task('mongoexport')).state,'available');
  assert.equal(decide(base,task('mongoimport')).state,'available');
  assert.equal(decide({...base,read_only:true},task('mongoimport')).state,'readonly');
  assert.equal(decide(base,task('mongoimport',{mode:'delete'})).state,'available');
  assert.match(blocked(decide(base,task('mongoimport',{mode:'merge'})))!,/update/);
  assert.match(blocked(decide(base,task('mongoimport',{drop:true})))!,/dropCollection/);
  assert.match(blocked(decide(base,task('mongostat')))!,/serverStatus/);
  assert.match(blocked(decide(base,task('mongotop')))!,/top/);
  assert.equal(decide(base,task('mongofiles',{prefix:'art',action:'list'})).state,'available');
  assert.equal(decide(base,task('mongofiles',{prefix:'art',action:'put'})).state,'available');
  assert.equal(decide(base,task('mongofiles',{prefix:'art',action:'put',replace:true})).state,'denied');
  assert.equal(decide(base,task('mongofiles',{prefix:'art',action:'get'})).state,'denied');
});
test('Backup permissions follow actual topology and unresolved archive contents stay unconfirmed',()=>{
  const caps:Capabilities={topology:'replica_set',commands:[],nodes:[],warning:'',sessions:true,transactions:{supported:true}};
  const dump=toolRule('mongodump','','',{backup_mode:'consistent'},caps);
  assert.deepEqual(relatedTargets(base,dump),[{database:'local',collection:'oplog.rs'}]);
  assert.equal(decide(base,dump).state,'unknown');
  assert.match(blocked(decide({...base,checks:[...base.checks,{database:'local',collection:'oplog.rs',allowed:[]}]},dump))!,/oplog.rs/);
  assert.equal(decide(base,toolRule('mongorestore','','',{},caps)).state,'unknown');
  assert.equal(decide(base,toolRule('mongorestore','','',{restore_mode:'sharded'},caps)).state,'unsupported');
  assert.equal(decide(base,toolRule('mongotop','','',{},{...caps,topology:'sharded'})).state,'unsupported');
  assert.match(blocked(decide(base,toolRule('mongodump','','',{backup_mode:'consistent'},{...caps,topology:'standalone'})))!,/fsync/);
});
