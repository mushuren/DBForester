import { isFind, object, type Doc, type Query } from '../../../shared/document-query';
import { editableSource } from './resultModel';
import type { Execution } from '../../shared/types';

export function fullReadReason(query:Query|undefined, row:Doc, stale:boolean, reason?:string) {
  if (reason) return reason;
  if (stale || !query) return '查询结果已失效，请重新查询。';
  if (!isFind(query)) return '聚合结果无法对应到一篇原始文档。';
  if (!editableSource(query) || !Object.hasOwn(row,'_id') || row._id===undefined)
    return '当前结果缺少可靠的原始 _id，无法读取完整文档。';
}

export async function currentForCopy(query:Query, row:Doc, execute:(command:Doc)=>Promise<Execution>) {
  const reason=fullReadReason(query,row,false);
  if (reason) throw new Error(reason);
  const {result,context_id}=await execute({
    find:query.collection, filter:{_id:{$eq:row._id}}, collation:{locale:'simple'}, limit:2, singleBatch:true,
  });
  if (context_id || !object(result) || !Array.isArray(result.documents) || result.has_more)
    throw new Error('未能完整核对文档，未复制。');
  const [document]=result.documents;
  if (!result.documents.length) throw new Error('文档已不存在，未复制。请重新查询。');
  if (result.documents.length!==1 || !object(document) || JSON.stringify(document._id)!==JSON.stringify(row._id))
    throw new Error('无法唯一确定原始文档，未复制。');
  return document;
}
