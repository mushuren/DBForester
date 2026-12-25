export const previewChunk = 32 * 1024;
export const previewLimit = 128 * 1024;

export function textBoundary(value: string, offset: number) {
  const unit = value.charCodeAt(offset);
  return unit >= 0xdc00 && unit <= 0xdfff ? offset - 1 : Math.min(value.length, offset);
}

export function previewRange(value: string, page: number): [number, number] {
  if (value.length <= previewLimit) return [0, value.length];
  return [textBoundary(value, (page - 1) * previewChunk), textBoundary(value, page * previewChunk)];
}

type Kind = 'oid' | 'number' | 'date' | 'key' | 'string' | 'boolean' | 'null' | 'punctuation';
type Accent = 'oid' | 'number' | 'integer' | 'date';
interface Run { kind: Kind; text: string }
interface Fields { [field: string]: Fields | Accent }

// Only the overview endpoint has this schema. Arbitrary documents can contain
// identical dollar-prefixed keys, even when they came from MongoDB.
const overview: Fields = {
  hello: {
    topologyVersion: { processId: 'oid', counter: 'integer' },
    localTime: 'date', lastWrite: { lastWriteDate: 'date', majorityWriteDate: 'date' },
    maxBsonObjectSize: 'integer', maxMessageSizeBytes: 'integer', maxWriteBatchSize: 'integer',
    minWireVersion: 'integer', maxWireVersion: 'integer', logicalSessionTimeoutMinutes: 'integer',
  },
  buildInfo: { bits: 'integer', maxBsonObjectSize: 'integer' },
  serverStatus: {
    localTime: 'date', uptime: 'number', uptimeMillis: 'integer', uptimeEstimate: 'integer',
    connections: { current: 'integer', available: 'integer', totalCreated: 'integer', active: 'integer', rejected: 'integer' },
    mem: { bits: 'integer', resident: 'integer', virtual: 'integer' },
  },
};

function integer(value: string, bits: number) {
  if (!/^-?(?:0|[1-9]\d{0,18})$/.test(value)) return false;
  const n = BigInt(value);
  return BigInt.asIntN(bits, n) === n;
}

function accent(value: string, start: number, kind: Accent): { kind: Kind; offset: number } | undefined {
  // Bound lookahead to the size of a scalar, never parse the whole document.
  const wrapper = value.slice(start, start + 160);
  const match = kind === 'oid' ? /^\{\s*"\$oid"\s*:\s*("[0-9a-fA-F]{24}")\s*\}/d.exec(wrapper)
    : kind === 'date' ? /^\{\s*"\$date"\s*:\s*\{\s*"\$numberLong"\s*:\s*("(-?\d+)")\s*\}\s*\}/d.exec(wrapper)
    : /^\{\s*"\$number(Int|Long|Double)"\s*:\s*("([^"]+)")\s*\}/d.exec(wrapper);
  if (!match) return;
  if (kind === 'date' && !integer(match[2], 64)) return;
  if (kind === 'number' || kind === 'integer') {
    const [, type, , raw] = match;
    if (type === 'Double') {
      if (kind === 'integer' || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(raw)) return;
    } else if (!integer(raw, type === 'Int' ? 32 : 64)) return;
    return { kind: 'number', offset: start + match.indices![2][0] };
  }
  return { kind, offset: start + match.indices![1][0] };
}

interface Cursor {
  offset: number;
  kind: Kind;
  stack: { close: string; fields?: Fields }[];
  next?: Fields | Accent;
  accent?: ReturnType<typeof accent>;
}

// Keep lexical state only at visited page boundaries, including tokens split
// across pages. The source is never converted to JS numbers or re-serialized.
export function createJsonHighlighter(value: string, format: 'json' | 'overview' = 'json') {
  const pages = new Map<number, Cursor>();
  const token = /[\s,:]+|["{}[\]]|true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
  const quote = /["\\]/g;
  const colon = /\s*:/y;
  return (start = 0, end = value.length): Run[] => {
    const saved = pages.get(start);
    const state: Cursor = saved ? { ...saved, stack: saved.stack.slice() }
      : { offset: 0, kind: 'punctuation', stack: [], next: format === 'overview' ? overview : undefined };
    const runs: Run[] = [];
    function append(from: number) {
      if (state.offset <= start) return;
      const text = value.slice(Math.max(start, from), Math.min(end, state.offset));
      const previous = runs.at(-1);
      if (previous?.kind === state.kind) previous.text += text;
      else runs.push({ text, kind: state.kind });
    }
    if (state.offset > start) append(start);
    while (state.offset < end) {
      const from = token.lastIndex = state.offset;
      const part = token.exec(value)?.[0];
      if (!part) return [];
      state.offset = token.lastIndex;
      state.kind = 'punctuation';
      if (part === '"') {
        quote.lastIndex = state.offset;
        while (true) {
          const next = quote.exec(value);
          if (!next) return [];
          if (next[0] === '"') break;
          quote.lastIndex++;
        }
        state.offset = colon.lastIndex = quote.lastIndex;
        if (colon.test(value)) {
          state.kind = 'key';
          const fields = state.stack.at(-1)?.fields;
          const key = fields && value.slice(from + 1, state.offset - 1);
          state.next = fields && key && Object.hasOwn(fields, key) ? fields[key] : undefined;
        } else {
          state.kind = state.accent?.offset === from ? state.accent.kind : 'string';
          state.next = undefined;
        }
      } else if (part === '{' || part === '[') {
        if (part === '{' && typeof state.next === 'string') state.accent = accent(value, from, state.next);
        state.stack.push({ close: part === '{' ? '}' : ']',
          fields: part === '{' && typeof state.next === 'object' ? state.next : undefined });
        state.next = undefined;
      } else if (part === '}' || part === ']') {
        if (state.stack.pop()?.close !== part) return [];
      } else if (!/^[\s,:]/.test(part)) {
        state.kind = part === 'null' ? 'null' : part === 'true' || part === 'false' ? 'boolean' : 'number';
        state.next = undefined;
      }
      append(from);
    }
    if (end === value.length && state.stack.length) return [];
    if (end < value.length) pages.set(end, state);
    return runs;
  };
}
