import assert from 'node:assert/strict';
import test from 'node:test';
import { DraftStore,type DraftGroup } from '../../src/web/shared/workspace/drafts';
import { compactJson,draftComparison } from '../../src/web/shared/workspace/draftComparison';
import { draftCommandKind,commandEditTarget,pipelineEditTarget } from '../../src/shared/command-read';
import { validPendingSummaries,pendingEditDescription } from '../../src/shared/pending-edits';

const scope=JSON.stringify(['user',true,'connection',1,'admin',false,'origin','orders'])+'\u001fcatalog';
const field={key:scope+'\u001ftext',jsonPaths:['']};
function group(overrides:Partial<DraftGroup>={}):DraftGroup {
 return {id:scope+'\u001fcommand',scope,page:'catalog',fields:[field],summary:{id:scope+'\u001fcommand',page:'catalog',pageLabel:'命令目录',label:'命令编辑',connectionId:'connection',connectionName:'连接 A',database:'actual',collection:'orders',status:'pending'},locator:{command:'insert'},include:true,privateChanged:false,volatile:false,...overrides};
}
test('查询缓存独立于待处理编辑，初始值和格式空白不提醒，恢复原值清除',()=>{
 const store=new DraftStore();
 store.set(scope+'\u001ffilter','{"a":1}','{}');
 assert(store.dirty);assert.deepEqual(store.pending(),[]);
 store.registerGroup(group());assert.deepEqual(store.pending(),[]);
 store.set(field.key,' { "\u0061" : 1 } ','{"a":1}');
 assert.deepEqual(store.pending(),[]);
 store.set(field.key,'{"a":2}','{"a":1}');assert.equal(store.pending().length,1);
 store.set(field.key,'{"a":1}','{"a":1}');assert.deepEqual(store.pending(),[]);
});
test('JSON 比较保留数值精度、字段数组顺序及字符串内空格和转义',()=>{
 assert.equal(compactJson(' { "x": 9007199254740993 } '),'{"x":9007199254740993}');
 for(const [a,b] of [['{"x":9007199254740993}','{"x":9007199254740992}'],['{"a":1,"b":2}','{"b":2,"a":1}'],['[1,2]','[2,1]'],['" a "',' "a"'],['1.0','1']]){
  assert.notEqual(draftComparison(a,['']),draftComparison(b,['']));
 }
 const escaped=JSON.stringify('x \\" y \\ z');
 assert.equal(compactJson(' \n'+escaped+'\t '),escaped);
 assert.notEqual(draftComparison(' Name '),draftComparison('Name'));
 assert.equal(draftComparison({group:undefined,name:''}),draftComparison({name:''}));
 assert.equal(draftComparison([undefined]),draftComparison([null]));
 assert.notEqual(compactJson('\u00a0{}'),'{}');
 assert.notEqual(draftComparison('{"x":1 2}',['']),draftComparison('{"x":12}',['']));
});
test('只读命令按实际内容分类，Profiler、修复验证及写入聚合保留提醒',()=>{
 for(const input of ['{"find":"orders","filter":{"a":1}}','{"profile":-1}','{"profile":{"$numberInt":"-1"}}','{"validate":"orders"}','{"explain":{"find":"orders"}}','{"aggregate":"orders","pipeline":[{"$match":{}}]}']){
  assert.equal(draftCommandKind(input),'read',input);
 }
 for(const input of ['{"profile":1}','{"validate":"orders","repair":true}','{"aggregate":"orders","pipeline":[{"$out":"copy"}]}','{"aggregate":"orders","pipeline":[{"$merge":"copy"}]}']){
  assert.equal(draftCommandKind(input),'write',input);
 }
 assert.equal(draftCommandKind('{"insert":"orders","documents":[]}',false,['insert']),'write');
 for(const input of ['{','{}','[]','{"mystery":1}','{"aggregate":"orders","pipeline":[{"$mystery":1}]}'])assert.equal(draftCommandKind(input),'incomplete',input);
 assert.equal(draftCommandKind('[{"$match":{}}]',true),'read');
 assert.equal(draftCommandKind('[{"$facet":{"branch":[{"$merge":"copy"}]}}]',true),'write');
 for(const input of ['{}','[1]','[{}]','[{"$mystery":1}]'])assert.equal(draftCommandKind(input,true),'incomplete',input);
});
test('同一表单合并摘要，显示实际目标而定位保留原始作用域',async()=>{
 const store=new DraftStore(),second={key:scope+'\u001fname'};
 store.set(field.key,'{"a":1}','{}');store.set(second.key,'name','');
 const item=group({fields:[field,second]});store.registerGroup(item);
 assert.equal(store.pending().length,1);assert(validPendingSummaries(store.pending()));
 assert.equal(pendingEditDescription(store.pending()[0]),'命令目录 · 连接 A · actual.orders · 命令编辑');
 assert.deepEqual(pipelineEditTarget('[{"$merge":{"into":{"db":"output","coll":"copy"}}}]','source','orders'),{database:'output',collection:'copy'});
 assert.deepEqual(commandEditTarget('{"renameCollection":"source.orders","to":"dest.orders"}','admin'),{database:'source',collection:'orders'});
 let reviewed:DraftGroup|undefined;
 const stop=store.registerReviewer(scope,received=>{reviewed=received;return true;});
 assert(await store.review(item.id,100));
 assert.equal(reviewed?.scope,scope);assert.equal(reviewed?.summary.database,'actual');assert.equal(reviewed?.locator.command,'insert');
 stop();assert.equal(await store.review(item.id,20),false);
 assert(!validPendingSummaries([{...store.pending()[0],password:'secret'}]));
 assert(!validPendingSummaries(true));assert(validPendingSummaries([]));
});
test('成功响应只确认实际发送内容，途中继续编辑及迟到响应不会被清除',()=>{
 const store=new DraftStore();store.registerGroup(group());
 store.set(field.key,'{"a":1}','{}');
 const accept=store.capture([field]);
 store.set(field.key,'{"a":2}','{}');accept();
 assert.equal(store.pending().length,1);assert.equal(store.baseline(field.key,''),'{"a":1}');
 store.set(field.key,' { "a": 1 } ','{}');assert.deepEqual(store.pending(),[]);
 const late=store.capture([field]);store.set(field.key,'{"fresh":1}','{}',true);late();
 assert.equal(store.baseline(field.key,''),'{"fresh":1}');
 const other=store.capture([field]);store.clear();store.set(field.key,'{"newLogin":1}','{}');other();
 assert.equal(store.baseline(field.key,''),'{}');
});
test('部分成功与不确定结果保留待核对，失败不更改基线',()=>{
 const store=new DraftStore();store.set(field.key,'{"a":1}','{}');store.registerGroup(group());
 const complete=store.completion(group().id);complete(true);
 assert.equal(store.pending()[0].status,'review');
 assert.equal(store.read(field.key,''),'{"a":1}');
 store.set(field.key,'{}','{}');assert.equal(store.pending()[0].status,'review');
 store.forgetGroup(group().id);complete(true);assert.deepEqual(store.pending(),[]);
});
test('未缓存表单离开时清除，权限与登录变化作废定位和旧回执',async()=>{
 const store=new DraftStore();const item=group({privateChanged:true,volatile:true});
 store.registerGroup(item);assert(store.hasUncachedEdits('other'));assert(!store.hasUncachedEdits(item.id));
 store.releaseGroup(item.id);assert.deepEqual(store.pending(),[]);
 store.set(field.key,'{"a":1}','{}');store.registerGroup(group());
 const late=store.capture([field]);store.prune(new Set());late();
 assert.deepEqual(store.pending(),[]);assert.equal(await store.review(item.id,10),false);
});
