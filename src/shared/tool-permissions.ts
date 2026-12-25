import { cluster, collection, database, type Capabilities, type Requirement, type Rule } from './permissions.js';

export function gridRules(db:string,bucket:string,empty=false):Record<'list'|'download'|'upload'|'remove',Rule>{
  const files=(action:string)=>collection(action,db,bucket+'.files');
  const chunks=(action:string)=>collection(action,db,bucket+'.chunks');
  const write={write:true,primary:true};
  return {
    list:{needs:[files('find')]},
    download:{needs:[files('find'),chunks('find')]},
    // The Node driver checks both indexes on the first file of an empty bucket.
    upload:{...write,needs:[files('find'),files('insert'),chunks('insert'),
      ...(empty?[files('listIndexes'),chunks('listIndexes')]:[])]},
    remove:{...write,needs:[files('find'),files('remove'),chunks('remove')]},
  };
}

const conditional='部分权限取决于输入文件、选项或已有集合，执行时由 MongoDB 核验。';
export const lockRequirements=[cluster('inprog'),cluster('fsync'),cluster('unlock')];

export function toolRule(tool:string,db:string,coll:string,options:Record<string,unknown>,caps?:Capabilities):Rule {
  const needs:Requirement[]=[];
  const rule:Rule={minimum:'admin',needs};
  const native=options.native_options as Record<string,unknown>|undefined;
  const check=(action:string)=>needs.push(collection(action,db,coll));
  switch(tool){
    case 'bsondump':break;
    case 'mongostat':needs.push(cluster('serverStatus'));break;
    case 'mongotop':
      if(caps?.topology==='sharded')rule.unsupported='mongotop 需要直连 mongod 节点。';
      needs.push(cluster('top'));break;
    case 'mongofiles':{
      const prefix=String(options.prefix||'fs'),action=String(options.action??'list');
      const grid=gridRules(db,prefix);
      if(['list','search'].includes(action))return {...rule,...grid.list};
      if(['get','get_id','get_regex'].includes(action))return {...rule,...grid.download};
      if(['delete','delete_id'].includes(action))return {...rule,...grid.remove};
      if(['put','put_id'].includes(action))return {...rule,...grid.upload,
        needs:[...grid.upload.needs!,...(options.replace?grid.remove.needs!:[])]};
      return {...rule,write:true,uncertain:conditional};
    }
    case 'mongoexport':
      needs.push(database('listCollections',db));
      check('find');break;
    case 'mongoimport':{
      rule.write=rule.primary=true;
      const mode=options.mode||'insert';
      if(mode!=='delete')check('insert');
      if(mode==='delete')check('remove');
      if(mode==='upsert'||mode==='merge')check('update');
      if(options.drop)check('dropCollection');
      if(native?.bypassDocumentValidation)check('bypassDocumentValidation');
      break;
    }
    case 'mongodump':
      if(db)needs.push(database('listCollections',db));
      if(db && coll){ check('find');check('listIndexes'); }
      else rule.uncertain=conditional;
      if(options.backup_mode==='consistent'){
        rule.write=rule.primary=true;
        if(caps?.topology==='replica_set')needs.push(collection('find','local','oplog.rs'));
        if(caps?.topology==='sharded')needs.push(cluster('getCmdLineOpts'),...lockRequirements);
        if(caps?.topology==='standalone')needs.push(...lockRequirements);
      }
      break;
    case 'mongorestore':
      rule.write=rule.primary=true;
      if(options.restore_mode==='sharded'){
        if(caps && caps.topology!=='sharded')rule.unsupported='分片恢复需要连接 mongos 路由。';
        needs.push(cluster('inprog'));
      }
      if(options.oplog_replay)needs.push(cluster('applyOps'));
      if(db && coll && !options.ns_to){
        check('insert');
        if(options.drop)check('dropCollection');
        if(native?.bypassDocumentValidation)check('bypassDocumentValidation');
      }
      rule.uncertain=conditional;
      break;
    default:rule.uncertain=conditional;
  }
  return rule;
}
