/** Ignore layout whitespace, retaining JSON tokens, number precision, key order and string spaces. */
export function compactJson(text: string) {
  // Append slices, not one string per character of a multi-megabyte field.
  let quoted = false, start = 0;
  const parts: string[] = [];
  for (let i=0; i<text.length; i++) {
    const c = text[i];
    if (c === '"') quoted = !quoted;
    else if (quoted && c === '\\') i++;
    else if (!quoted && /[\t\r\n ]/.test(c)) {
      if (start<i) parts.push(text.slice(start,i));
      start = i+1;
    }
  }
  if (!start) return text;
  parts.push(text.slice(start));
  return parts.join('');
}
export function draftComparison(value: unknown, jsonPaths: readonly string[] = [], prefix = ''): string {
  if (jsonPaths.includes(prefix) && typeof value === 'string') {
    // Validation only: never serialize parsed numbers back into the comparison.
    try { JSON.parse(value); return JSON.stringify(compactJson(value)); }
    catch { return 'invalid:' + JSON.stringify(value); }
  }
  if (Array.isArray(value)) return '[' + value.map((item, index) => draftComparison(item === undefined ? null : item, jsonPaths, prefix ? prefix + '.' + index : String(index))).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.entries(value).filter(([,item])=>item!==undefined).map(([key, item]) => JSON.stringify(key) + ':' + draftComparison(item, jsonPaths, prefix ? prefix + '.' + key : key)).join(',') + '}';
  return JSON.stringify(value) ?? 'undefined';
}
