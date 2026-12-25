import { writesPipeline } from './command-read.js';
import { allDatabases, cluster, collection, database, type Capabilities, type Requirement, type Rule } from './permissions.js';

const simpleStages=new Set(('$addFields $bucket $bucketAuto $count $densify $documents $fill $geoNear $group $limit $match '+
  '$project $redact $replaceRoot $replaceWith $sample $set $setWindowFields $skip $sort $sortByCount $unset $unwind '+
  '$changeStreamSplitLargeEvent').split(' '));
const object=(value:unknown):value is Record<string,unknown>=>!!value && typeof value==='object'&&!Array.isArray(value);

export function aggregateRule(db:string, source:unknown, pipeline:unknown, caps?:Capabilities, bypass=false):Rule {
  const write=writesPipeline(pipeline);
  const needs:Requirement[]=[];
  const rule:Rule={needs,write,primary:write};
  const uncertain=()=>{rule.uncertain='无法完整确认管道所需权限，执行时由 MongoDB 核验。';};
  const target=(value:unknown,defaultDb:string) => {
    if(typeof value==='string' && value) return {db:defaultDb,coll:value};
    if(object(value) && typeof value.coll==='string' && value.coll && (!('db' in value)||typeof value.db==='string'))
      return {db:typeof value.db==='string'?value.db:defaultDb,coll:value.coll};
    uncertain();
  };
  function visit(stages:unknown,currentDb:string,coll?:string,root=true,depth=0) {
    if (depth>40 || !Array.isArray(stages)) {uncertain();return;}
    const first=object(stages[0])?Object.keys(stages[0])[0]:undefined;
    if (root && coll && !['$collStats','$indexStats','$planCacheStats','$listSearchIndexes'].includes(first??''))
      needs.push(collection('find',currentDb,coll));
    for (const stage of stages) {
      if(!object(stage)||Object.keys(stage).length!==1){uncertain();continue;}
      const name=Object.keys(stage)[0], value=stage[name];
      if(simpleStages.has(name))continue;
      switch(name){
        case '$collStats': case '$indexStats': case '$planCacheStats': case '$listSearchIndexes':
          if (coll) needs.push(collection(name==='$planCacheStats'?'planCacheRead':name.slice(1),currentDb,coll));
          else uncertain();
          break;
        case '$lookup': case '$graphLookup': case '$unionWith': {
          const input=name==='$unionWith'?(object(value)?value.coll:value):object(value)?value.from:undefined;
          const from=input===undefined?undefined:target(input,currentDb);
          const sub=object(value)?value.pipeline:undefined;
          if (sub!==undefined)visit(sub,from?.db??currentDb,from?.coll,true,depth+1);
          else if (from)needs.push(collection('find',from.db,from.coll));
          else uncertain();
          break;
        }
        case '$facet':
          if (object(value)) for(const branch of Object.values(value))visit(branch,currentDb,coll,false,depth+1);
          else uncertain();
          break;
        case '$out': case '$merge': {
          const out=target(name==='$merge'&&object(value)?value.into:value,currentDb);
          if(out)for(const action of ['insert',name==='$merge'?'update':'remove',...(bypass?['bypassDocumentValidation']:[])])
            needs.push(collection(action,out.db,out.coll));
          break;
        }
        case '$changeStream':
          if (caps?.topology==='standalone')rule.unsupported='变更订阅需要副本集或分片集群。';
          if (coll)needs.push(collection('changeStream',currentDb,coll));
          else for (const action of ['changeStream','find'])
            needs.push(object(value)&&value.allChangesForCluster?allDatabases(action):database(action,currentDb));
          break;
        case '$currentOp':
          if(object(value)&&value.allUsers===true || caps?.topology==='sharded')needs.push(cluster('inprog'));
          break;
        case '$shardedDataDistribution':
          if(caps && caps.topology!=='sharded')rule.unsupported='分片数据分布需要连接 mongos 路由。';
          needs.push(cluster('shardedDataDistribution'));
          break;
        case '$querySettings':needs.push(cluster('querySettings'));break;
        case '$listSessions':case '$listLocalSessions':
          if(object(value)&&value.allUsers===true)needs.push(cluster('listSessions'));
          else uncertain();
          break;
        default:uncertain();
      }
    }
  }
  visit(pipeline,db,typeof source==='string'?source:undefined);
  return rule;
}
