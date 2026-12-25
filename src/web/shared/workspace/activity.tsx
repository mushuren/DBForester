import { createContext, useContext, useLayoutEffect, useRef , useSyncExternalStore } from 'react';
import { useDraftState } from './draftState';
import { PageActivity } from './pageActivity';
export const PageActivityContext = createContext<PageActivity | null>(null);
export const ReadScopeContext = createContext('session');
export function usePageActivity() { return useContext(PageActivityContext); }
const noopSubscribe = () => () => {};
const alwaysActive = () => true;
export function usePageActive() {
  const activity = usePageActivity();
  return useSyncExternalStore(activity?.subscribe ?? noopSubscribe, activity?.snapshot ?? alwaysActive);
}
export function usePageLeave(callback: () => void) {
  const activity = usePageActivity();
  const latest = useRef(callback); latest.current = callback;
  useLayoutEffect(() => activity?.onLeave(() => latest.current()), [activity]);
}
export function useVisibleValue<T>(value:T):T {
  const active = usePageActive(), previous = useRef(value);
  if (active) previous.current = value;
  return previous.current;
}
/** Also clears drafts belonging to closed dialogs, whose editors are unmounted. */
export function useJsonDraft(key:string,initial:string|(()=>string)) {
  const [value,setValue,reset,clearPrivate,field]=useDraftState(key,initial,{jsonPaths:['']});
  usePageLeave(clearPrivate);
  return [value,setValue,reset,field] as const;
}
