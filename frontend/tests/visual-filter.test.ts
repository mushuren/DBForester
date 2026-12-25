import assert from 'node:assert/strict';
import test from 'node:test';
import { EJSON } from 'bson';
import { nativeText, parseNative, parseField, readQuery, toConditions, fromConditions } from '../../src/shared/document-query';
import { buildFilter, ConditionError, emptyCondition, emptyGroup, readFilter, type Condition, type Scalar } from '../../src/web/features/documents/visualFilter';
import { collectFields } from '../../src/web/features/documents/queryAssist';

const field=(name:string,type:Scalar['type'],text?:string,op:Condition['op']='eq'):Condition=>({field:name,op,values:[{type,text}]});
const encode=(...rows:Condition[])=>buildFilter({join:'and',rows});
const value=(type:Scalar['type'],text:string)=>(EJSON.deserialize(encode(field('n',type,text)),{relaxed:false}) as any).n.$eq;

test('BSON types match the server decoder, including exact long, decimal, date and ObjectId values',()=>{
  assert.equal(value('String','25'),'25');
  assert.equal(value('Int32','25')._bsontype,'Int32');
  assert.equal(value('Int64','9223372036854775807').toString(),'9223372036854775807');
  assert.equal(value('Int64','-9223372036854775808').toString(),'-9223372036854775808');
  assert.equal(value('Double','25')._bsontype,'Double');
  assert.equal(value('Decimal128','123456789012345678901234567890.1234').toString(),'123456789012345678901234567890.1234');
  assert.equal(value('Date','2024-02-29T19:10:30.009+08:00').toISOString(),'2024-02-29T11:10:30.009Z');
  assert.equal(value('ObjectId','ABCDEF0123456789ABCDEF01').toHexString(),'abcdef0123456789abcdef01');
  assert.equal(value('Boolean','false'),false);
  assert.equal(value('Null',''),null);
  assert.equal(value('String',''),'');
  assert.equal(value('String',' a,b '),' a,b ');
});

test('no type coercion or silent overflow is allowed',()=>{
  for(const [type,text] of [
    ['Int32','2147483648'],['Int32','-2147483649'],['Int32','1.5'],['Int64','9223372036854775808'],
    ['Int64','-9223372036854775809'],['Boolean','0'],['Date','2023-02-29T00:00:00Z'],['Date','2020-01-01T00:00:00'],
    ['Date','2020-01-01T24:00:00Z'],['ObjectId','abc'],['Double','nan'],['Double','1e999'],['Double','1e-400'],
    ['Decimal128','1.12345678901234567890123456789012345'],['Decimal128','1e6200'],
  ] as const)assert.throws(()=>value(type,text),ConditionError,type+' '+text);
});

test('initial filter alone may be empty, incomplete rows or empty groups have a location',()=>{
  assert.deepEqual(buildFilter(emptyGroup()),{});
  for(const row of [emptyCondition(),field('age','String'),field('bad..field','Null'),field('$or','String','x'),
    field('a.$expr','Int32','2'),field('age','Null',undefined,'gt'),{field:'a',op:'in' as const,values:[]},emptyGroup()])
    assert.throws(()=>buildFilter({join:'and',rows:[row]}),e=>e instanceof ConditionError&&!!e.location);
  assert.throws(()=>buildFilter({join:'and',rows:[{join:'or',rows:[emptyGroup()]}]}),/嵌套/);
});

test('repeated fields, nested OR, independent list values, missing and null retain their meaning',()=>{
  const source={$and:[
    {'author.age':{$gte:{$numberInt:'18'}}},{'author.age':{$lt:{$numberInt:'55'}}},
    {$or:[{a:{$in:['a,b',false,null,{$numberLong:'9007199254740993'}]}},{b:{$nin:['',true]}}]},
    {c:{$exists:false}},{d:{$exists:true}},{e:{$eq:null}},{f:{$ne:'x'}},{g:{$lte:'z'}},
  ]};
  assert.deepEqual(buildFilter(readFilter(source)),source);
  assert.deepEqual(buildFilter(readFilter({age:{$gt:21,$lte:44}})),
    {$and:[{age:{$gt:{$numberInt:'21'}}},{age:{$lte:{$numberInt:'44'}}}]});
  assert.equal(value('Int32','-2147483648').valueOf(),-2147483648);
});

test('native and JSON round trip retain typed filters, sort, projection, skip and limit',()=>{
  const from=parseField('{key:ObjectId("0123456789abcdef01234567"), born:ISODate("2024-02-29"), age:20, active:true}','test');
  const filter=buildFilter(readFilter(from));
  const source=readQuery('demo',{find:'authors',filter,projection:{name:1},sort:{name:-1},skip:7,limit:10},'query');
  const parsed=parseNative(nativeText(source),'demo');
  assert.deepEqual(fromConditions(source,toConditions(parsed)),source);
  assert.deepEqual(buildFilter(readFilter({d:{$date:{$numberLong:'0'}}})),{d:{$eq:{$date:'1970-01-01T00:00:00.000Z'}}});
  assert.deepEqual(buildFilter(readFilter({n:2147483648})),{n:{$eq:{$numberLong:'2147483648'}}});
});

test('reject the whole conversion on unsupported expressions, never drop a branch',()=>{
  for(const source of [
    {$expr:{$gt:['$a','$b']}},{a:{$elemMatch:{b:1}}},{name:{$regex:'x'}},{n:{$in:[]}},
    {n:{$gt:1,$not:{$eq:2}}},{field:[1,2]},{name:{$regularExpression:{pattern:'x',options:'i'}}},
    {$or:[{b:1},{$and:[{a:2},{$or:[{b:1},{c:2}]}]}]},{a:1,$or:[{b:1},{c:2}]},
    {tag:{$in:['a',{$oid:'invalid'}]}},{d:{$date:{$numberLong:'999999999999999999'}}},
  ]){
    const text=JSON.stringify(source);assert.throws(()=>readFilter(source),/保留原始查询/);assert.equal(JSON.stringify(source),text);
  }
});

test('suggestions inspect only bounded returned fields and hold no sample values',()=>{
  const hints=new Map<string,Set<string>>();
  const names=collectFields([{author:{age:{$numberLong:'3000000000'},name:'private'}},{author:{age:'test'}}],[],hints);
  assert(names.includes('author.age'));
  assert.deepEqual([...hints.get('author.age')!],['Int64','String']);
  assert(!JSON.stringify([...hints]).includes('private'));
  assert.equal(collectFields([Object.fromEntries(Array.from({length:1000},(_,i)=>['n'+i,1]))]).length,500);
});
