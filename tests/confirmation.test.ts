import { validateSpec } from '../src/core/tool-options.js';
import { expandsManagement } from '../src/core/group-risk.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { commandReview, fileReview, jobReview, responseFor, toolReview } from '../src/shared/confirmation.js';
import { requireConfirmation } from '../src/core/confirmation.js';

const c = {id:'one',name:'office',updated_at:1};
const rule = (command: Record<string, unknown>, database = 'admin') => commandReview(c, { database, command });
test('review is bound to the actual object, resource, request and revision', () => {
  const cmd = { dropUser: 'admin_literature' }, r = rule(cmd);
  assert.equal(r.expected, cmd.dropUser);
  const proof = responseFor(r, cmd.dropUser)!;
  requireConfirmation(r, proof);
  for (const bad of [undefined, {...proof, kind:'click' as const}, {...proof, value:'office'}])
    assert.throws(() => requireConfirmation(r, bad));
  for (const other of [rule(cmd,'other'),rule({...cmd, comment:'changed'}),rule({dropRole:cmd.dropUser}),
    commandReview({...c,updated_at:2},{database:'admin',command:cmd})])
    assert.throws(() => requireConfirmation(other, proof));
});
test('write classification uses actual options, not the editor entry point', () => {
  for (const cmd of [{profile: -1},{find:'items'},{aggregate:'items',pipeline:[]}]) assert.equal(rule(cmd).level,'direct');
  for (const cmd of [{insert:'items'},{update:'items',updates:[{multi:false}]},{createIndexes:'items',indexes:[{name:'a'}]},{validate:'items'}])
    assert.equal(rule(cmd).level,'click');
  for (const cmd of [{update:'items',updates:[{multi:true}]},{update:'items',updates:[{},{}]},{drop:'items'},{delete:'items'}])
    assert.equal(rule(cmd).expected,'items');
  for (const cmd of [{createIndexes:'items',indexes:[{name:'ttl',expireAfterSeconds:0}]},{collMod:'items',index:{name:'ttl',expireAfterSeconds:30}},{dropIndexes:'items',index:'ttl'}])
    assert.equal(rule(cmd).expected,'ttl');
  for(const stage of [{$merge:{into:{db:'b',coll:'dest'}}},{$out:'dest'}])
    assert.equal(rule({aggregate:'src',pipeline:[stage]}).expected,'dest');
  assert.equal(rule({setParameter:1}).expected,'office');
});
test('all-document deletion needs an explicit scope acknowledgement',()=>{
  const r = rule({delete:'items',deletes:[{q:{},limit:{$numberInt:'0'}}]});
  assert.throws(()=>requireConfirmation(r,responseFor(r,'items')));
  requireConfirmation(r,responseFor(r,'items',true));
});
test('read, export, maintenance, GridFS and recovery have distinct requirements',()=>{
  assert.equal(toolReview(c,{tool:'mongostat'}).level,'direct');
  assert.equal(toolReview(c,{tool:'mongodump'}).level,'click');
  assert.equal(toolReview(c,{tool:'mongodump',options:{backup_mode:'consistent'}}).expected,c.name);
  assert.equal(toolReview(c,{tool:'mongofiles',options:{action:'put',replace:true,filename:'file'}}).expected,'file');
  assert.equal(fileReview(c,'a','b','file').level,'click');
  assert.equal(fileReview(c,'a','b','file',1).expected,'file');
  assert.equal(jobReview(c,'id',{result:'partial',note:'checked'}).level,'click');
});

test('role inheritance is compared by management action and covered resource scope',()=>{
  const grant = (db:string,collection='',actions=['grantRole']) => [{resource:{db,collection},actions}];
  assert(!expandsManagement(grant(''),grant('books')));
  assert(!expandsManagement(grant('books'),grant('books','authors')));
  assert(!expandsManagement(grant('books'),grant('books','',['find','update'])));
  assert(expandsManagement(grant('books','authors'),grant('books')));
  assert(expandsManagement(grant('books'),grant('library')));
  assert(expandsManagement(grant('books'),grant('books','',['grantRole','dropUser'])));
  assert(expandsManagement([], [{resource:{cluster:true},actions:['replSetConfigure']}]));
  assert.throws(()=>expandsManagement([],[{resource:{cluster:true}}]),/完整权限/);
});

test('full deletion in a multi-namespace write binds to the connection and the complete batch',()=>{
  const cmd={bulkWrite:1,nsInfo:[{ns:'shop.books'},{ns:'shop.stock'}],
    ops:[{insert:0,document:{sku:1}},{delete:1,multi:true,filter:{}}]};
  const r=rule(cmd);
  assert.equal(r.expected,c.name);
  assert.equal(r.fullDelete,true);
  const proof=responseFor(r,c.name,true);
  requireConfirmation(r,proof);
  assert.throws(()=>requireConfirmation(rule({...cmd,ops:cmd.ops.slice(1)}),proof));
});

test('maintenance requires a separate acknowledgement and binds both connection revisions',()=>{
  const spec={tool:'mongodump',options:{backup_mode:'consistent'}} as const;
  assert.throws(()=>validateSpec(spec),/维护窗口/);
  const backup={...spec,options:{...spec.options,maintenance_confirmed:true,config_server_connection_id:'two'}};
  const config={id:'two',name:'config',updated_at:1};
  const r=toolReview(c,backup,config);
  assert.throws(()=>requireConfirmation(toolReview(c,backup,{...config,updated_at:2}),responseFor(r,c.name)));
  assert.equal(toolReview(c,{tool:'mongofiles',options:{action:'delete_id',id:'file-id',filename:'ignored'}}).expected,c.name);
});
