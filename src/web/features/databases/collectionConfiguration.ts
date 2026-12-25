import type { JsonObject } from '../../shared/types';

const editable = ['validator', 'validationLevel', 'validationAction', 'expireAfterSeconds', 'changeStreamPreAndPostImages'];
export function collectionConfiguration(options: JsonObject = {}): JsonObject {
  return Object.fromEntries(editable.filter(key => Object.hasOwn(options, key)).map(key => [key, options[key]]));
}
function stable(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => JSON.stringify(key) + ':' + stable(item)).join(',') + '}';
  return JSON.stringify(value) ?? 'undefined';
}
export function collectionChanges(before: JsonObject, draft: unknown) {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft))
    throw new Error('集合配置必须是 JSON 对象。');
  const changes = Object.entries(draft).filter(([key, value]) => stable(value) !== stable(before[key]));
  return {
    options: Object.fromEntries(changes),
    rows: changes.map(([key, after]) => ({ key, before: before[key], after })),
  };
}
