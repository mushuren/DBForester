import { isFind, object, type Doc, type Query } from '../../../shared/document-query.js';

export interface WindowData {
  documents: Doc[];
  columns: string[];
  first: number;
  loaded: number;
  offset: number;
  bytes: number[];
  more: boolean;
}
export interface Snapshot extends WindowData {
  query: Query;
  executedAt: number;
  stale?: boolean;
  duration: number;
  response: unknown;
}
export function matchesQuery(previous: Query, current: () => Query) {
  try {
    const next=current();
    return previous.database===next.database && previous.collection===next.collection &&
      JSON.stringify(previous.command)===JSON.stringify(next.command);
  } catch { return false; }
}
export const emptyWindow: WindowData = { documents: [], columns: [], first: 0, loaded: 0, offset: 0, bytes: [], more: false };

// Page offsets are absolute. Keep the current page and the incoming batch even for unusually large EJSON values.
export function appendBatch(previous: WindowData, rows: Doc[], more: boolean, offset = previous.offset): WindowData {
  const columns = new Set(previous.columns);
  for (const row of rows) for (const key of Object.keys(row)) columns.add(key);
  const documents = previous.documents.concat(rows);
  const bytes = previous.bytes.concat(rows.map(row => JSON.stringify(row).length * 2));
  let total = bytes.reduce((sum, size) => sum + size, 0), drop = 0;
  while (previous.first + drop < offset && (documents.length - drop > 1000 || total > 16 * 1024 * 1024)) {
    total -= bytes[drop++];
  }
  const names = [...columns];
  if (columns.has('_id') && names[0] !== '_id') names.unshift(...names.splice(names.indexOf('_id'), 1));
  return { documents: documents.slice(drop), bytes: bytes.slice(drop), first: previous.first + drop,
    columns: names, loaded: previous.loaded + rows.length, offset, more };
}
export function editableSource(q: Query) {
  if (!isFind(q)) return false;
  const projection = q.command.projection;
  // A computed or replaced _id cannot identify the original document.
  if (!object(projection)) return true;
  if (Object.keys(projection).some(k => k.startsWith('_id.'))) return false;
  const id = projection._id;
  return id === undefined || id === 1 || id === true || object(id) && id.$numberInt === '1';
}

const types: Record<string,string> = {
  $oid:'ObjectId', $date:'Date', $numberLong:'Long', $numberInt:'Int32', $numberDecimal:'Decimal128',
  $numberDouble:'Double', $regularExpression:'RegExp', $binary:'Binary', $timestamp:'Timestamp',
  $minKey:'MinKey', $maxKey:'MaxKey', $undefined:'Undefined', $symbol:'Symbol', $code:'Code',
};
export function typeOf(v: unknown) {
  if (v === undefined) return 'Missing';
  if (v === null) return 'Null';
  if (Array.isArray(v)) return 'Array';
  if (!object(v)) return typeof v === 'boolean' ? 'Boolean' : typeof v === 'number' ? 'Number' : 'String';
  const keys = Object.keys(v);
  return keys.length === 1 && Object.hasOwn(types, keys[0]) ? types[keys[0]] : 'Object';
}
export function branch(v: unknown) { return Array.isArray(v) || typeOf(v) === 'Object'; }
export function display(v: unknown): string {
  if (v === undefined) return '缺失';
  if (v === '') return '""';
  if (Array.isArray(v)) return 'Array[' + v.length + ']';
  if (!object(v)) return String(v);
  const type = typeOf(v);
  if (type === 'Object') return 'Object{' + Object.keys(v).length + '}';
  const inner = Object.values(v)[0];
  if (type === 'Date' && object(inner)) {
    const date = new Date(Number(inner.$numberLong));
    return Number.isFinite(+date) ? date.toISOString() : String(inner.$numberLong);
  }
  if (type === 'RegExp' && object(inner)) return '/' + inner.pattern + '/' + inner.options;
  return object(inner) ? JSON.stringify(inner) : String(inner);
}
export function cellValue(row: Doc, key: string) { return Object.hasOwn(row, key) ? row[key] : undefined; }

export function orderBy(q: Query, path: string, direction: 1 | -1): Query {
  if (!path || path.split('.').some(p => !p || p.startsWith('$'))) throw new Error('此字段不能直接用作排序路径');
  if (!isFind(q)) {
    const pipeline = q.command.pipeline as Doc[];
    const steps = pipeline.at(-1)?.$sort ? pipeline.slice(0, -1) : pipeline.slice();
    return { ...q, command: { ...q.command, pipeline: [...steps, { $sort: { [path]: direction } }] } };
  }
  return { ...q, command: { ...q.command, sort: { [path]: direction } } };
}

// Keep only visible columns and a small overscan in the DOM for wide collections.
export function visibleColumns(keys: string[], width: (key:string) => number, left: number, viewport: number) {
  const total = keys.reduce((n,k) => n + width(k),0);
  if (keys.length <= 40) return { keys, before:0, after:0, total };
  const start = Math.max(0,Math.min(total - viewport,left) - 400);
  let first=0, last=0, before=0, end=0;
  while (first < keys.length && before + width(keys[first]) <= start) before += width(keys[first++]);
  last=first; end=before;
  while (last < keys.length && end < start + viewport + 900) end += width(keys[last++]);
  return { keys:keys.slice(first,last), before, after:total-end, total };
}
