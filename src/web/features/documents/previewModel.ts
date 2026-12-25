import { isFind, object, type Query } from '../../../shared/document-query';
import type { PermissionState } from '../../../shared/permissions';

export function autoPreviewDecision(input: {
  requested:boolean; idle:boolean; loaded:boolean; optedIn:boolean; revision?:string;
  type?:string; permission:PermissionState;
}) {
  if (!input.requested || !input.idle) return 'skip';
  if (!input.loaded || !input.type || input.permission === 'checking') return 'wait';
  if (!input.optedIn || input.type !== 'collection' || input.permission !== 'available') return 'skip';
  return input.revision ? 'read' : 'wait';
}

export const emptyMessage = {
  empty:'当前集合暂无文档',
  unmatched:'没有匹配的文档',
  noRows:'本次查询未返回文档',
};
export function emptyReason(query: Query, type?:string, more=false):keyof typeof emptyMessage {
  const c = query.command;
  if (more || !isFind(query) || c.skip || c.min || c.max || c.hint || c.tailable) return 'noRows';
  if (object(c.filter) && Object.keys(c.filter).length) return 'unmatched';
  return type === 'collection' ? 'empty' : 'noRows';
}
