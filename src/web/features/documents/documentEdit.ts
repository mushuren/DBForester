import { guardedReplacement } from '../../../shared/document-compare';
import { rowsFrom } from '../../shared/api/json';
import type { Execution, JsonObject } from '../../shared/types';

export type DocumentSource = 'query' | 'aggregate' | 'other';
function identifier(value: unknown) {
  return JSON.stringify(value, (_key, item) => {
    if (item && typeof item === 'object' && Object.keys(item).length === 1) {
      const numeric = item.$numberInt ?? item.$numberDouble;
      if (typeof numeric === 'string' && numeric.trim() && Number.isFinite(Number(numeric)))
        return Number(numeric);
    }
    return item;
  });
}
export function canEditDocument(source: DocumentSource, document: JsonObject) {
  return source === 'query' && Object.hasOwn(document, '_id') && document._id !== undefined;
}

export async function loadOriginalDocument(
  source: DocumentSource,
  collection: string,
  row: JsonObject,
  execute: (command: JsonObject) => Promise<Execution>,
): Promise<JsonObject> {
  if (!canEditDocument(source, row)) throw new Error('只有含 _id 的普通查询结果可以编辑。');
  const document = await readCurrentDocument(collection, row, execute);
  if (!document) throw new Error('原文档已不存在或无法完整读取，请重新查询。');
  return document;
}

export async function readCurrentDocument(
  collection: string, row: JsonObject, execute: (command: JsonObject) => Promise<Execution>,
): Promise<JsonObject | undefined> {
  const response = await execute({ find: collection, filter: { _id: row._id }, limit: 1, singleBatch: true });
  if (!Array.isArray((response.result as JsonObject | undefined)?.documents))
    throw new Error('未能核对当前文档。');
  const documents = rowsFrom(response.result);
  if (!documents.length) return undefined;
  if (documents.length !== 1 || identifier(documents[0]._id) !== identifier(row._id))
    throw new Error('原文档已不存在或无法完整读取，请重新查询。');
  return documents[0];
}

function singleCount(value: unknown) {
  if (value === 0 || value === 1) return value;
  if (!value || typeof value !== 'object') return undefined;
  const entries = Object.entries(value);
  if (entries.length !== 1 || !/^\$number(Int|Long|Double|Decimal)$/.test(entries[0][0])) return undefined;
  const raw = entries[0][1];
  if (typeof raw === 'string' && /^[01](?:\.0+)?$/.test(raw)) return Number(raw);
  return undefined;
}

export function singleWriteStatus(value: unknown, action: 'replace'|'delete') {
  const result = value as JsonObject | undefined;
  const matched = singleCount(result?.n);
  if (matched === 0) return 'missing';
  if (matched !== 1) return 'unknown';
  if (action === 'delete') return 'saved';
  const modified = singleCount(result?.nModified);
  return modified === 1 ? 'saved' : modified === 0 ? 'unchanged' : 'unknown';
}

export function replacementCommand(collection: string, original: JsonObject, replacement: unknown): JsonObject {
  if (!replacement || typeof replacement !== 'object' || Array.isArray(replacement))
    throw new Error('替换文档必须是一个 JSON 对象。');
  const document = replacement as JsonObject;
  if (Object.keys(document).some((key) => key.startsWith('$')))
    throw new Error('替换文档不能包含顶层更新操作符。');
  if (!Object.hasOwn(document, '_id') || identifier(document._id) !== identifier(original._id))
    throw new Error('编辑时必须保留原 _id。');
  return guardedReplacement(collection,original,document);
}
