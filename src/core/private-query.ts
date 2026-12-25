import { BSON } from 'mongodb';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Doc } from '../shared/document-query.js';
import { AppError } from './errors.js';
import { protect } from './private-files.js';
import { decode, encode } from './serialization.js';

export const queryFilename='query.ejson';

// Apply the workbench decoder first, then carry its BSON values through a
// canonical Extended JSON round trip. No fallback to an empty filter.
export function canonicalFilter(filter:Doc) {
  try {
    const value=decode({filter}).filter;
    if (!value || Object.getPrototypeOf(value)!==Object.prototype) throw new Error();
    const text=JSON.stringify(encode(value));
    if (Buffer.compare(BSON.serialize(value),BSON.serialize(decode(JSON.parse(text))))!==0) throw new Error();
    return text;
  } catch {
    throw new AppError(422,'EXPORT_FILTER','无法无损转换当前筛选条件，请使用本页导出。');
  }
}

export async function writeQueryFile(directory:string, query:string|undefined) {
  if (!query) throw new AppError(409,'EXPORT_QUERY_MISSING','临时筛选条件已丢失，任务已停止。请重新核对导出范围。');
  const filename=path.join(directory,queryFilename);
  const handle=await fs.open(filename,'wx',0o600);
  try {
    await protect(filename);
    await handle.writeFile(query,'utf8');
  } finally { await handle.close(); }
  return filename;
}
