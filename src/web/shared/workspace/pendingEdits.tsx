import { draftCommandKind,commandEditTarget } from '../../../shared/command-read';
import { useRemote } from './useRemote';
import { listFrom } from '../api/api';
import { createContext, useContext, useLayoutEffect, useRef } from 'react';
import type { PendingEditSummary } from '../../../shared/pending-edits';
import type { DraftField } from './draftState';
import { DraftScopeContext, DraftStoreContext } from './draftState';
import type { DraftGroup } from './drafts';
import { usePageActive } from './activity';
export const PendingOwnerContext = createContext<{ connectionId?: string; connectionName?: string; database?: string; collection?: string }>({});
export const pageLabels: Record<string, string> = { documents: '文档工作台', databases: '数据库与集合', indexes: '索引管理', principals: '用户与角色', catalog: '命令目录', cluster: '集群与诊断', sessions: '会话与订阅', tools: '官方工具与任务', connections: '连接管理', team: '团队与授权' };
type EditOptions = {
  key: string; label: string; fields?: DraftField[]; include?: boolean;
  locator?: Record<string, string>; database?: string; collection?: string;
  changed?: boolean; volatile?: boolean; enabled?: boolean;
};
export function usePendingEdit(options: EditOptions) {
  const store = useContext(DraftStoreContext), scope = useContext(DraftScopeContext), owner = useContext(PendingOwnerContext);
  const id = scope + '\u001f' + options.key, fields = options.fields ?? [];
  const page = scope.split('\u001f')[1] ?? '';
  const summary: PendingEditSummary = { id, page, pageLabel: pageLabels[page] ?? page, label: options.label,
    ...owner, database: options.database ?? owner.database, collection: options.collection ?? owner.collection, status: 'pending' };
  useLayoutEffect(() => {
    if (options.enabled === false) { store?.forgetGroup(id); return; }
    store?.registerGroup({ id, scope, page, fields: fields.map(({ key, jsonPaths }) => ({ key, jsonPaths })),
      summary, locator: options.locator ?? {}, include: options.include !== false,
      privateChanged: !!options.changed || fields.some(field => field.privateChanged), volatile: !!options.volatile });
  });
  useLayoutEffect(() => () => store?.releaseGroup(id), [store, id]);
  return {
    id,
    capture() {
      const accepts = fields.map(field => field.capture()), complete = store?.completion(id);
      return {
        accept() { accepts.forEach(accept => accept()); complete?.(false); },
        review() { complete?.(true); },
      };
    },
    commandOptions() {
      const accepts = fields.map(field => field.capture()), complete = store?.completion(id);
      return { onOutcome: (outcome: string) => {
        if (outcome === 'succeeded') { accepts.forEach(accept => accept()); complete?.(false); }
        else if (outcome === 'partial' || outcome === 'unknown' || outcome === 'pending') complete?.(true);
      } };
    },
    clear() { store?.forgetGroup(id); },
  };
}
export function usePendingReview(callback: (group: DraftGroup) => boolean) {
  const store = useContext(DraftStoreContext), scope = useContext(DraftScopeContext), active = usePageActive();
  const latest = useRef(callback); latest.current = callback;
  useLayoutEffect(() => {
    if (!active) return;
    return store?.registerReviewer(scope, group => latest.current(group));
  }, [store, scope, active]);
}
type ReviewListener = (id: string) => Promise<void>;
let reviewListener: ReviewListener | undefined;
export function bindPendingReview(listener: ReviewListener) { reviewListener = listener; return () => { if (reviewListener === listener) reviewListener = undefined; }; }
export async function reviewPendingEdit(id: string) { await reviewListener?.(id); }

export function useCommandEditKind(text:string,database:string){
  const catalog=useRemote<unknown>('/catalog');
  return {kind:draftCommandKind(text,false,listFrom<{name:string}>(catalog.data,'commands').map(item=>item.name)),target:commandEditTarget(text,database)};
}
