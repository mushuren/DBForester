import { aggregateRule } from './aggregate-permissions.js';
import { adminReadCommands, readCommand, writesPipeline } from './command-read.js';
import { deploymentReason, deploymentRequirement } from './deployment.js';
import { principalRule } from './principal-permissions.js';
import { allDatabases, cluster, collection, database, type Capabilities, type Requirement, type Rule } from './permissions.js';

type Command = Record<string,unknown>;
type Entry = {name:string;target?:string;status?:string};
const record=(value:unknown):value is Command=>!!value && typeof value==='object'&&!Array.isArray(value);
const number=(v:unknown)=>Number(record(v)?v.$numberInt??v.$numberLong??v.$numberDouble??v.$numberDecimal:v);
const list=(names:string)=>new Set(names.split(/\s+/));
const mappings=(pairs:string):Map<string,string>=>new Map(pairs.split(/\s+/).map(pair=>{
  const [name,action=name]=pair.split(':');return [name,action];
}));

// Audited separately from the catalog's non-exhaustive documentation examples.
// Unknown and conditional commands retain MongoDB's final authorization check.
const intrinsic=list('hello buildInfo connectionStatus isdbgrid listCommands ping whatsmyuri');
const principals=list('createUser dropAllUsersFromDatabase dropUser grantRolesToUser revokeRolesFromUser updateUser usersInfo '+
  'createRole dropRole dropAllRolesFromDatabase grantPrivilegesToRole grantRolesToRole invalidateUserCache '+
  'revokePrivilegesFromRole revokeRolesFromRole rolesInfo updateRole');
const clusters=mappings('appendOplogNote replSetAbortPrimaryCatchUp:replSetStateChange replSetFreeze:replSetStateChange '+
  'replSetGetConfig replSetGetStatus replSetInitiate:replSetConfigure replSetMaintenance:replSetStateChange '+
  'replSetReconfig:replSetConfigure replSetResizeOplog replSetStepDown:replSetStateChange replSetSyncFrom:replSetStateChange '+
  'addShard cleanupOrphaned flushRouterConfig getShardMap listShards removeShard shardingState '+
  'transitionFromDedicatedConfigServer transitionToDedicatedConfigServer autoCompact:compact dropConnections fsync fsyncUnlock:unlock '+
  'getDefaultRWConcern getClusterParameter getParameter logRotate removeQuerySettings:querySettings rotateCertificates '+
  'setFeatureCompatibilityVersion setClusterParameter setParameter setQuerySettings:querySettings setDefaultRWConcern '+
  'setUserWriteBlockMode shutdown connPoolStats getCmdLineOpts getLog hostInfo serverStatus lockInfo:serverStatus top logApplicationMessage:applicationMessage');
const databases=mappings('dropDatabase dbHash dbStats');
const collections=mappings('count:find distinct:find find planCacheClear:planCacheWrite planCacheClearFilters:planCacheIndexFilter '+
  'planCacheListFilters:planCacheIndexFilter planCacheSetFilter:planCacheIndexFilter collMod compact compactStructuredEncryptionData '+
  'convertToCapped createIndexes:createIndex drop:dropCollection dropIndexes:dropIndex listIndexes reIndex collStats validate '+
  'createSearchIndexes dropSearchIndex updateSearchIndex setIndexCommitQuorum:createIndex');
const namespaces=mappings('analyzeShardKey clearJumboFlag configureQueryAnalyzer moveChunk moveCollection moveRange:moveChunk '+
  'refineCollectionShardKey reshardCollection shardCollection:enableSharding split:splitChunk unshardCollection dataSize:find '+
  'balancerCollectionStatus:enableSharding setAllowMigrations:moveChunk mergeChunks:splitChunk mergeAllChunksOnShard:splitChunk '+
  'abortReshardCollection:reshardCollection cleanupReshardCollection:reshardCollection commitReshardCollection:reshardCollection '+
  'abortMoveCollection:moveCollection abortUnshardCollection:unshardCollection');
const conditional=list('configureCollectionBalancing balancerStatus balancerStart balancerStop aggregate mapReduce bulkWrite delete findAndModify insert update applyOps '+
  'addShardToZone checkMetadataConsistency enableSharding movePrimary removeShardFromZone updateZoneKeyRange '+
  'killAllSessions killAllSessionsByPattern create cloneCollectionAsCapped currentOp filemd5 killOp listCollections listDatabases renameCollection explain profile validateDBMetadata');
const unconfirmed=list('killSessions getAuditConfig setAuditConfig');

export function commandClassification(name:string) {
  if(intrinsic.has(name))return 'intrinsic';
  if(principals.has(name))return 'principal';
  if(clusters.has(name))return 'cluster';
  if(databases.has(name))return 'database';
  if(collections.has(name))return 'collection';
  if(namespaces.has(name))return 'namespace';
  if(conditional.has(name))return 'conditional';
  if(unconfirmed.has(name))return 'unconfirmed';
}

const unknown='此命令的权限取决于具体参数或运行状态，将由 MongoDB 核验。';
const text=(value:unknown)=>typeof value==='string' && value && !value.startsWith('__REQUIRED_') && !value.startsWith('<')?value:undefined;
function namespace(value:unknown) {
  const ns=text(value);
  if(!ns)return;
  const split=ns.indexOf('.');
  if(split>0 && split<ns.length-1)return {db:ns.slice(0,split),coll:ns.slice(split+1)};
}
function mutation(db:string,coll:string,action:string,bypass:boolean,upsert=false) {
  const needs=[collection(action,db,coll)];
  if(upsert)needs.push(collection('insert',db,coll));
  if(bypass && action!=='remove')needs.push(collection('bypassDocumentValidation',db,coll));
  return needs;
}
function bulk(db:string,command:Command):Rule {
  const needs:Requirement[]=[];
  const rule:Rule={needs};
  if(!Array.isArray(command.ops)||!Array.isArray(command.nsInfo))return {uncertain:unknown};
  const seen=new Set<string>();
  for(const op of command.ops){
    if(!record(op)){rule.uncertain=unknown;continue;}
    const kind='insert' in op?'insert':'update' in op?'update':'delete';
    const index=number(op[kind]);
    const ref=command.nsInfo[index],target=record(ref)?namespace(ref.ns):undefined;
    if(!target){rule.uncertain=unknown;continue;}
    const key=[index,kind,!!op.upsert].join('/');
    if(seen.has(key))continue;
    seen.add(key);
    needs.push(...mutation(target.db||db,target.coll,kind==='delete'?'remove':kind,!!command.bypassDocumentValidation,!!op.upsert));
  }
  return rule;
}

export function createRule(db:string,command:Command,canReadView?:boolean):Rule{
  const name=text(command.create);
  if(!name)return {uncertain:unknown};
  const create=collection('createCollection',db,name);
  if(!command.viewOn) {
    const needs:Rule['needs']=[[create,collection('insert',db,name)]];
    if(command.capped)needs.push(collection('convertToCapped',db,name));
    return {needs};
  }
  const pipeline=aggregateRule(db,command.viewOn,command.pipeline??[]);
  if(canReadView===false)return {needs:[create]};
  return {needs:[create,...pipeline.needs??[]],uncertain:canReadView?pipeline.uncertain:unknown};
}

function grants(db:string,body:Command,caps?:Capabilities,canReadView?:boolean):Rule {
  const name=Object.keys(body)[0],value=body[name],coll=text(value),bypass=body.bypassDocumentValidation===true;
  const unsure={uncertain:unknown};
  const action=commandClassification(name);
  if(action==='principal')return principalRule(db,body);
  if(action==='intrinsic')return {};
  if(action==='cluster')return {needs:[cluster(clusters.get(name)!)]};
  if(action==='database')return {needs:[database(databases.get(name)!,db)]};
  if(action==='collection')return coll?{needs:[collection(collections.get(name)!,db,coll)]}:unsure;
  if(action==='namespace'){
    const ns=namespace(value);
    return ns?{needs:[collection(namespaces.get(name)!,ns.db,ns.coll)]}:unsure;
  }
  switch(name){
    case 'aggregate': return typeof value==='string'&&!coll?unsure:aggregateRule(db,value,body.pipeline,caps,bypass);
    case 'mapReduce': {
      if(!coll)return unsure;
      const out=body.out;
      const needs=[collection('find',db,coll)];
      if(record(out)&&out.inline)return {needs};
      const target=record(out)?text(out.merge??out.reduce??out.replace):text(out);
      if(!target)return {needs,...unsure};
      const dest=record(out)?text(out.db)??db:db;
      return {needs:[...needs,...mutation(dest,target,record(out)&&(out.merge||out.reduce)?'update':'remove',false,true),
        ...(bypass?[collection('bypassDocumentValidation',dest,target)]:[])]};
    }
    case 'bulkWrite':return bulk(db,body);
    case 'delete':case 'insert':case 'update':case 'findAndModify':{
      if(!coll)return unsure;
      const findModify=name==='findAndModify';
      const op=name==='delete'||findModify&&body.remove?'remove':findModify?'update':name;
      const upsert=findModify?!!body.upsert:Array.isArray(body.updates)&&body.updates.some(row=>record(row)&&row.upsert===true);
      return {needs:[...mutation(db,coll,op,bypass,upsert),...(findModify?[collection('find',db,coll)]:[])]};
    }
    case 'listDatabases':return body.authorizedDatabases===false?{needs:[cluster('listDatabases')]}:{};
    case 'listCollections':return body.nameOnly===true&&body.authorizedCollections===true?{authorizedListing:db}:{needs:[database('listCollections',db)]};
    case 'create':return createRule(db,body,canReadView);
    case 'cloneCollectionAsCapped':{
      const to=text(body.toCollection);
      return coll&&to?{needs:[collection('find',db,coll),collection('insert',db,to),
        collection('createIndex',db,to),collection('convertToCapped',db,to)]}:unsure;
    }
    case 'validateDBMetadata':
      // The command checks the database scope even with a collection filter.
      if(!body.db)return {needs:[allDatabases('validate')]};
      return text(body.db)?{needs:[database('validate',text(body.db))]}:unsure;
    case 'renameCollection':{
      const old=namespace(value),to=namespace(body.to);
      if(!old||!to)return unsure;
      const needs=old.db===to.db?[database('renameCollectionSameDB',old.db)]:
        [collection('find',old.db,old.coll),collection('dropCollection',old.db,old.coll),
          collection('insert',to.db,to.coll),collection('createIndex',to.db,to.coll)];
      if(body.dropTarget)needs.push(collection('dropCollection',to.db,to.coll));
      return {needs,...(old.db!==to.db?unsure:{})};
    }
    case 'applyOps':return {needs:[cluster('applyOps')],...unsure};
    case 'enableSharding':case 'movePrimary':
      return coll?{needs:[database(name==='movePrimary'?'moveChunk':'enableSharding',coll)]}:unsure;
    case 'configureCollectionBalancing':{
      const ns=namespace(value);
      if(!ns)return unsure;
      const needs=[collection('splitChunk',ns.db,ns.coll)];
      if('enableBalancing' in body)needs.push(collection('moveChunk',ns.db,ns.coll));
      return {needs};
    }
    case 'balancerStart':case 'balancerStop':case 'balancerStatus':
      return {needs:[collection(name==='balancerStatus'?'find':'update','config','settings')]};
    case 'addShardToZone':case 'removeShardFromZone':case 'updateZoneKeyRange':{
      // The cluster grant is an alternative to the entire set of config privileges.
      const actions=name==='updateZoneKeyRange'
        ? [collection('find','config','shards'),...['find','update','remove'].map(a=>collection(a,'config','tags'))]
        : [collection('update','config','shards')];
      if(name==='removeShardFromZone')actions.push(collection('find','config','tags'));
      return {needs:actions.map(action=>[cluster('enableSharding'),action])};
    }
    case 'checkMetadataConsistency':
      return {needs:[coll?[cluster(name),database(name,db),collection(name,db,coll)]:
        db==='admin'?cluster(name):[cluster(name),database(name,db)]]};
    case 'filemd5':return {needs:[collection('find',db,(text(body.root)??'fs')+'.chunks')]};
    case 'currentOp':return body.$ownOps===true&&caps?.topology!=='sharded'?{}:{needs:[cluster('inprog')]};
    case 'killOp':return caps?.topology==='sharded'?{needs:[cluster('killop')]}:unsure;
    case 'killAllSessions':case 'killAllSessionsByPattern':return {needs:[cluster('killAnySession')],...unsure};
    case 'profile':return number(value)===-1
      ? {needs:[[database('enableProfiler',db),collection('find',db,'system.profile')]]}
      : {needs:[database('enableProfiler',db)]};
    default:return unsure;
  }
}

const dataEdits=list('insert update delete findAndModify bulkWrite');
const primaryWrites=list('create collMod createIndexes drop dropIndexes dropDatabase renameCollection');
const managed=list('startSession getMore killCursors endSessions refreshSessions commitTransaction abortTransaction');
export function commandRule(db:string,input:unknown,mode:'command'|'operation',caps?:Capabilities,entries:Entry[]=[],canReadView?:boolean):Rule{
  if(!record(input))return {minimum:mode==='command'?'admin':'reader',uncertain:unknown};
  const original=Object.keys(input)[0];
  let body=input,depth=0;
  while(record(body.explain)&&Object.keys(body)[0]==='explain'&&++depth<40)body=body.explain;
  const name=Object.keys(body)[0];
  if(depth>=40)return {minimum:'admin',uncertain:unknown};
  if(managed.has(original))return {minimum:mode==='command'?'admin':'reader',write:original==='commitTransaction'};
  const read=readCommand(body.profile!==undefined?{...body,profile:number(body.profile)}:body,item=>Object.keys(item)[0]);
  const edit=dataEdits.has(original)||original==='aggregate'&&writesPipeline(input.pipeline);
  const minimum=mode==='command'||adminReadCommands.has(original)||!read&&!edit?'admin':read?'reader':'editor';
  const rule=grants(db,body,caps,canReadView);
  const requirement=deploymentRequirement(input,key=>entries.find(item=>item.name===key));
  if(requirement) {
    if(caps)rule.unsupported=deploymentReason(requirement,caps)??rule.unsupported;
    else rule.uncertain='无法核实目标部署，请重新检测。';
  }
  else if(caps?.commands.length && entries.some(item=>item.name===name&&item.status==='supported') && !caps.commands.includes(name))
    rule.unsupported='当前目标节点未提供命令 '+name+'。';
  return {...rule,minimum,write:!read,primary:rule.primary || edit || primaryWrites.has(name) || caps?.primaryOnly?.includes(name)};
}
