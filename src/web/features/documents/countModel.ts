import { object, type Doc } from '../../../shared/document-query';
import type { Execution } from '../../shared/types';
import { integerValue } from '../../shared/ui/presentation';

function unsupported(value:unknown):boolean {
  if (Array.isArray(value)) return value.some(unsupported);
  return object(value) && Object.entries(value).some(([key,child]) =>
    ['$where','$near','$nearSphere'].includes(key) || unsupported(child));
}

// A find hint may force a sparse index. Dropping it could change the result set.
export function countCommand(collection:string, command:Doc) {
  const {filter={},collation,let:variables}=command;
  if (!object(filter) || command.hint!==undefined || unsupported(filter)) return;
  return {
    aggregate:collection, pipeline:[{$match:filter},{$count:'matched'}], cursor:{},
    ...(collation===undefined?{}:{collation}), ...(variables===undefined?{}:{let:variables}),
  };
}

// Only an exhausted, empty $count result means zero.
export function matchedCount({result,context_id}:Execution):bigint|undefined {
  if (context_id || !object(result) || result.has_more!==false || !Array.isArray(result.documents)) return;
  const rows=result.documents;
  if (!rows.length) return 0n;
  if (rows.length!==1 || !object(rows[0])) return;
  const value=rows[0].matched;
  const n=typeof value==='number'||object(value) ? integerValue(value) : undefined;
  return n!==undefined && n>=0n ? n : undefined;
}
