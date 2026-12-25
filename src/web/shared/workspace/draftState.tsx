import { App } from 'antd';
import { createContext, useContext, useRef, useState, useSyncExternalStore, type SetStateAction } from 'react';
import { DraftStore, type DraftFieldKey } from './drafts';
import { hasCredentialDraft } from './pageActivity';
import { draftComparison } from './draftComparison';
export const DraftStoreContext = createContext<DraftStore | null>(null);
export const DraftScopeContext = createContext('');
const emptySubscribe = () => () => {};
const emptySnapshot = () => 0;
export function sensitiveDraft(value: unknown): boolean {
  if (typeof value === 'string') return hasCredentialDraft(value);
  if (!value || typeof value !== 'object') return false;
  // In a visual condition the sensitive key is a field path, not a JSON object key.
  if ('field' in value && 'op' in value && 'values' in value && typeof value.field==='string' &&
      /(?:^|\.)(pwd|password|uri|connectionString|secret|token)$/i.test(value.field))return true;
  return Object.entries(value).some(([key, item]) => (/^(pwd|password|uri|connectionString|secret|token)$/i.test(key) && item !== '' && item !== undefined && item !== null) || sensitiveDraft(item));
}
interface DraftReset {
  store: DraftStore | null;
  generation?: number;
  key: string;
  value: unknown;
  private: boolean;
  finish: () => void;
}
export function initializeDrafts(...entries: DraftReset[]) {
  const store = entries[0]?.store;
  if (entries.some(e => e.store !== store || e.generation !== store?.generation)) return false;
  if (store && !store.initialize(entries)) return false;
  entries.forEach(entry => entry.finish());
  return true;
}
export interface DraftField extends DraftFieldKey { changed: boolean; privateChanged: boolean; capture: () => () => void }
export function useDraftState<T>(key: string, initial: T | (() => T), options: { dirty?: boolean; jsonPaths?: readonly string[] } = {}) {
  const store = useContext(DraftStoreContext), scope = useContext(DraftScopeContext);
  const { message } = App.useApp();
  const generation = useRef(store?.generation);
  const fullKey = scope + '\u001f' + key;
  const defaults = useRef<{ key: string; value: T }>();
  if (!defaults.current || defaults.current.key !== fullKey) defaults.current = { key: fullKey, value: typeof initial === 'function' ? (initial as () => T)() : initial };
  const fallback = defaults.current.value;
  const [local, setLocal] = useState<{ key: string; value: T }>();
  const privateBaseline = useRef({ key: fullKey, value: fallback, epoch: 0 });
  if (privateBaseline.current.key !== fullKey) privateBaseline.current = { key: fullKey, value: fallback, epoch: privateBaseline.current.epoch + 1 };
  useSyncExternalStore(store?.subscribe ?? emptySubscribe, store?.snapshot ?? emptySnapshot);
  const value = local?.key === fullKey ? local.value : (store ? store.read(fullKey, fallback) : fallback);
  const setValue = (next: SetStateAction<T>) => {
    if (store && (store.generation !== generation.current || !store.accepts(fullKey))) return;
    const current=local?.key===fullKey?local.value:store?.read(fullKey,fallback)??fallback;
    const resolved = typeof next === 'function' ? (next as (value: T) => T)(current) : next;
    if (!store || !scope || sensitiveDraft(resolved) || local?.key===fullKey&&sensitiveDraft(privateBaseline.current.value)) {
      if (local?.key !== fullKey) privateBaseline.current.value = store?.baseline(fullKey, fallback) ?? fallback;
      store?.delete(fullKey); setLocal({ key: fullKey, value: resolved }); return;
    }
    const baseline=local?.key===fullKey?privateBaseline.current.value:fallback;
    if (store.set(fullKey, resolved, baseline, options.dirty === false)) {if(local?.key===fullKey)privateBaseline.current={key:fullKey,value:fallback,epoch:privateBaseline.current.epoch+1};setLocal(undefined);}
    else void message.warning('草稿空间已满，请先保存或清空其他草稿。');
  };
  const reset = (next: T = fallback) => {
    if (store && (store.generation !== generation.current || !store.accepts(fullKey))) return;
    privateBaseline.current = { key: fullKey, value: next, epoch: privateBaseline.current.epoch + 1 };
    if (!store || !scope || sensitiveDraft(next)) { store?.delete(fullKey); setLocal({ key: fullKey, value: next }); }
    else { setLocal(undefined); store.set(fullKey, next, next, true); }
  };
  const clearPrivate = () => {
    if (local?.key === fullKey) { privateBaseline.current={key:fullKey,value:fallback,epoch:privateBaseline.current.epoch+1}; setLocal(undefined); store?.delete(fullKey); }
  };
  const field: DraftField = {
    key: fullKey, jsonPaths: options.jsonPaths,
    changed: local?.key === fullKey ? options.dirty !== false && draftComparison(local.value, options.jsonPaths) !== draftComparison(privateBaseline.current.value, options.jsonPaths) : !!store?.changed({key:fullKey,jsonPaths:options.jsonPaths}),
    privateChanged: local?.key === fullKey && options.dirty !== false && draftComparison(local.value, options.jsonPaths) !== draftComparison(privateBaseline.current.value, options.jsonPaths),
    capture: () => {
      const accept = store?.capture([{ key: fullKey, jsonPaths: options.jsonPaths }]);
      const epoch = privateBaseline.current.epoch, submitted = value;
      return () => {
        accept?.();
        if (local?.key === fullKey && privateBaseline.current.key === fullKey && privateBaseline.current.epoch === epoch && generation.current === store?.generation) {
          privateBaseline.current.value = submitted;
          setLocal(current => current?.key === fullKey ? { ...current } : current);
        }
      };
    },
  };
  const initialization = {
    baseline: () => local?.key === fullKey ? privateBaseline.current.value : store ? store.baseline(fullKey,fallback) : fallback,
    prepare(next: T): DraftReset {
      const keepLocal = !store || !scope || sensitiveDraft(next);
      return { store, generation:generation.current, key:fullKey, value:next, private:keepLocal, finish: () => {
        privateBaseline.current = {key:fullKey,value:keepLocal ? next : fallback,epoch:privateBaseline.current.epoch+1};
        setLocal(keepLocal ? {key:fullKey,value:next} : undefined);
      }};
    },
  };
  return [value, setValue, reset, clearPrivate, field, initialization] as const;
}
