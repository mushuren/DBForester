/** Browser-safe read classification. Authorization remains in the server policy. */
export const readCommands = new Set('find aggregate count distinct explain listDatabases listCollections listIndexes dbStats collStats hello buildInfo ping serverStatus replSetGetStatus replSetGetConfig listShards balancerStatus balancerCollectionStatus getParameter getClusterParameter getDefaultRWConcern getLog hostInfo currentOp top getCmdLineOpts connectionStatus connPoolStats planCacheListFilters listCommands getShardMap isdbgrid whatsmyuri'.split(' '));
export const adminReadCommands = new Set('usersInfo rolesInfo profile validate dbHash getAuditConfig lockInfo dataSize checkMetadataConsistency'.split(' '));
export function writesPipeline(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(writesPipeline);
  return !!value && typeof value === 'object' && Object.entries(value).some(([key, item]) => key === '$out' || key === '$merge' || writesPipeline(item));
}
export function readCommand(command: Record<string, any>, nameOf: (value: Record<string, any>) => string): boolean {
  const name = nameOf(command);
  if (!readCommands.has(name) && !adminReadCommands.has(name)) return false;
  if (name === 'profile') return Number(command[name]) === -1;
  if (name === 'validate') return !command.repair;
  if (name === 'aggregate') return !writesPipeline(command.pipeline);
  if (name === 'explain') return !!command.explain && readCommand(command.explain, nameOf);
  return true;
}

const pipelineStages = new Set('$addFields $bucket $bucketAuto $changeStream $changeStreamSplitLargeEvent $collStats $count $currentOp $densify $documents $facet $fill $geoNear $graphLookup $group $indexStats $limit $listLocalSessions $listSessions $lookup $match $merge $out $planCacheStats $project $redact $replaceRoot $replaceWith $sample $search $searchMeta $set $setWindowFields $shardedDataDistribution $skip $sort $sortByCount $unionWith $unset $unwind $vectorSearch $listSearchIndexes $queryStats $querySettings $listSampledQueries'.split(' '));
function recognizedPipeline(value: unknown): boolean {
  return Array.isArray(value) && value.every(stage => {
    if(!stage || typeof stage!=='object' || Array.isArray(stage) || Object.keys(stage).length!==1)return false;
    const name=Object.keys(stage)[0], body=stage[name];
    if(!pipelineStages.has(name))return false;
    if(name==='$facet')return !!body && typeof body==='object' && Object.values(body).every(recognizedPipeline);
    if((name==='$lookup'||name==='$unionWith')&&body&&typeof body==='object'&&'pipeline' in body)return recognizedPipeline(body.pipeline);
    return true;
  });
}
export function draftCommandKind(text: string, pipeline = false, known: readonly string[] = []): 'read' | 'write' | 'incomplete' {
  try {
    const value = JSON.parse(text);
    if(pipeline) return recognizedPipeline(value) ? writesPipeline(value) ? 'write' : 'read' : 'incomplete';
    const nameOf=(item:Record<string,unknown>):string=>{
      if(!item || typeof item!=='object' || Array.isArray(item))throw Error('Invalid command');
      const name=Object.keys(item)[0];
      if(!name || name.startsWith('$') || (!readCommands.has(name)&&!adminReadCommands.has(name)&&!known.includes(name)))throw Error('Unknown command');
      if(name==='aggregate'&&!recognizedPipeline(item.pipeline))throw Error('Invalid pipeline');
      if(name==='profile'&&item.profile&&typeof item.profile==='object'){
        const keys=Object.keys(item.profile), number=(item.profile as Record<string,unknown>)[keys[0]];
        if(keys.length===1&&['$numberInt','$numberLong','$numberDouble','$numberDecimal'].includes(keys[0])&&typeof number==='string')item.profile=Number(number);
      }
      return name;
    };
    return readCommand(value,nameOf)?'read':'write';
  } catch { return 'incomplete'; }
}
/** Only resource names, never command bodies or credentials, enter an exit summary. */
export function commandEditTarget(text:string,database:string) {
  try {
    const body=JSON.parse(text), name=Object.keys(body)[0], target=body[name];
    if(name==='aggregate')return pipelineEditTarget(JSON.stringify(body.pipeline),database,typeof target==='string'?target:'');
    if(typeof target==='string'){
      if(['renameCollection','shardCollection','reshardCollection','unshardCollection','moveCollection','updateZoneKeyRange'].includes(name)){
        const split=target.indexOf('.');if(split>0)return {database:target.slice(0,split),collection:target.slice(split+1)};
      }
      if(['find','aggregate','count','distinct','insert','update','delete','findAndModify','create','drop','collMod','createIndexes','dropIndexes','listIndexes','validate','collStats'].includes(name))return {database,collection:target};
    }
  } catch { /* Incomplete input has no confirmed resource name. */ }
  return {database,collection:''};
}

export function pipelineEditTarget(text:string,database:string,collection:string) {
  try {
    const stages=JSON.parse(text), last=Array.isArray(stages)?stages.at(-1):undefined;
    const output=last?.$out ?? (typeof last?.$merge==='object'?last.$merge.into:last?.$merge);
    if(typeof output==='string')return {database,collection:output};
    if(output && typeof output==='object' && typeof output.coll==='string')return {database:typeof output.db==='string'?output.db:database,collection:output.coll};
  } catch { /* Keep the source target visible until the input can be parsed. */ }
  return {database,collection};
}
