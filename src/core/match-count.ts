import type { Document, MongoClient } from 'mongodb';
import { communicationLimit } from './connections.js';
import { AppError } from './errors.js';
import { encode } from './serialization.js';
import type { ExecutionInput } from '../shared/contracts.js';

// Only the generated two-stage read can opt in to cancellation. Native commands,
// explicit sessions and every write keep their existing cursor/receipt lifecycle.
export function validateCount(input:ExecutionInput, command:Document, read:boolean) {
  const steps = command.pipeline;
  if (!read || Object.keys(command)[0]!=='aggregate' || input.context_id || input.node || !input.target_revision || input.connection_revision === undefined ||
      typeof command.aggregate !== 'string' || !command.aggregate ||
      Object.keys(command).some(k=>!['aggregate','pipeline','cursor','collation','let'].includes(k)) ||
      !Array.isArray(steps) || steps.length!==2 ||
      !steps[0]?.$match || typeof steps[0].$match!=='object' || Array.isArray(steps[0].$match) ||
      Object.keys(steps[0]).length!==1 ||
      steps[1]?.$count!=='matched' || Object.keys(steps[1]).length!==1)
    throw new AppError(422,'INVALID_COUNT','请核对筛选条件和统计目标。');
}

export async function readCount(client:MongoClient, database:string, command:Document, signal:AbortSignal) {
  // $count returns at most one document. No long-lived workbench cursor is needed.
  const {cursor}=await client.db(database).command({
    ...command, cursor:{batchSize:2}, maxTimeMS:communicationLimit(client,'query'),
  },{signal,promoteValues:false,promoteLongs:false});
  if (String(cursor?.id)!=='0' || !Array.isArray(cursor.firstBatch) || cursor.firstBatch.length>1)
    throw new AppError(502,'COUNT_INCOMPLETE','统计未完成，实际匹配数量未知。');
  return {result:{documents:encode(cursor.firstBatch),has_more:false}};
}
