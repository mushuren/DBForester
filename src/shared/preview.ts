import type { ExecutionInput } from './contracts.js';

export function previewCommand(collection: string) {
  return {find:collection, filter:{}, limit:25, batchSize:25, singleBatch:true} as const;
}

// Inspect the unconverted JSON, before numeric options become BSON wrappers.
export function validPreview(input: ExecutionInput) {
  const {command} = input;
  return !!input.target_revision && input.connection_revision !== undefined &&
    !input.context_id && !input.match_count && !input.node && input.mode !== 'command' &&
    Object.keys(command)[0] === 'find' && typeof command.find === 'string' && !!command.find &&
    Object.keys(command).length === 5 && command.limit === 25 && command.batchSize === 25 &&
    command.singleBatch === true && !!command.filter && typeof command.filter === 'object' &&
    !Array.isArray(command.filter) && !Object.keys(command.filter).length;
}
