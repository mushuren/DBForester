import { review, type Destination } from './confirmation.js';
import type { QueryExportInput, ToolSpec } from './contracts.js';
import { object, readQuery, type Doc } from './document-query.js';

export interface ExportPlan {
  spec:ToolSpec;
  filter:Doc;
  fields?:string[];
  sort?:Doc;
  skip:number;
  limit:number;
}

type Source=Pick<QueryExportInput,'database'|'command'|'range'>;
const safeField=/^[\p{L}\p{N}_][\p{L}\p{N}_-]*$/u;
const direction=(v:unknown) => {
  if (v===1 || v===-1) return v;
  if (!object(v) || Object.keys(v).length!==1) return;
  const n=v.$numberInt ?? v.$numberLong;
  return n==='1'?1:n==='-1'?-1:undefined;
};

// A workbench export can only represent a subset of find(). Reject the whole
// conversion if any option or field could change which data is exported.
export function planExport({database,command,range}:Source):ExportPlan|{reason:string} {
  if (Object.keys(command)[0]!=='find')
    return {reason:'聚合结果无法直接转为 mongoexport 查询，可导出本页。'};
  if (Object.keys(command).some(k=>!['find','projection','filter','sort','limit','skip'].includes(k)))
    return {reason:'官方工具无法等价保留当前查询选项，可导出本页。'};
  let collection:string;
  try { collection=readQuery(database,command).collection; }
  catch { return {reason:'无法核对查询目标或条件，请重新查询。'}; }
  const filter=(command.filter??{}) as Doc, projection=(command.projection??{}) as Doc;
  let fields:string[]|undefined;
  if (Object.keys(projection).length) {
    // --fields in JSON mode always includes _id; a dotted field may include siblings.
    if (Object.entries(projection).some(([key,value])=>!safeField.test(key) || value!==true && direction(value)!==1))
      return {reason:'仅支持保留 _id 的顶层字段投影。嵌套、排除或计算字段请使用本页导出。'};
    fields=['_id',...Object.keys(projection).filter(key=>key!=='_id')];
    if (fields.length>1000 || fields.join(',').length>8192)
      return {reason:'导出字段列表过长，请缩小字段范围。'};
  }
  const sort:Doc={};
  for (const [key,value] of Object.entries((command.sort??{}) as Doc)) {
    const order=direction(value);
    if (!order || !key.split('.').every(part=>safeField.test(part)) || key==='__proto__')
      return {reason:'官方工具无法等价保留当前排序，请使用本页导出。'};
    sort[key]=order;
  }
  const skip=range==='all'?0:Number(command.skip??0),limit=range==='all'?0:Number(command.limit??0);
  if (skip>2147483647 || limit>2147483647 || JSON.stringify(sort).length>8192)
    return {reason:'排序或分页参数超过官方工具任务限制。'};
  const ordered=Object.keys(sort).length?sort:undefined;
  const spec:ToolSpec={tool:'mongoexport',database,collection,options:{
    type:'json',native_options:{jsonFormat:'canonical',assertExists:true},
    ...(fields?{fields}:{}),...(ordered?{sort}:{}),...(skip?{skip}:{}),...(limit?{limit}:{}),
  }};
  return {spec,filter,fields,sort:ordered,skip,limit};
}

// The fingerprint binds the original query as well as the user's explicit
// range choice, even when both produce the same numeric limit.
export function exportReview(connection:Destination,input:QueryExportInput) {
  return review(connection,['query-export',input.database,input.command,input.range,
    input.connection_revision,input.target_revision],'确认导出','click');
}
