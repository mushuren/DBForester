import { productName } from './brand.js';
import type { PendingEditSummary } from './pending-edits.js';
import type { ServiceActivity } from './service-control.js';

export type DesktopExitIntent = 'quit' | 'install';
export type DesktopExitAction = 'shown' | 'cancel' | 'confirm';
export interface DesktopExitSnapshot {
  drafts: PendingEditSummary[] | null;
  activity: Omit<ServiceActivity, 'rssBytes'> | null;
  downloads: number;
  updateDownloading: boolean;
}
export interface DesktopExitRequest {
  id: string;
  intent: DesktopExitIntent;
  phase: 'confirm' | 'stopping';
  snapshot: DesktopExitSnapshot;
  error?: string;
}
export interface DesktopExitState {
  revision: number;
  request: DesktopExitRequest | null;
}
export function isDesktopExitAction(value: unknown): value is DesktopExitAction {
  return value === 'shown' || value === 'cancel' || value === 'confirm';
}
export function desktopExitLabels(intent: DesktopExitIntent) {
  return intent === 'install'
    ? { title: `重启并更新 ${productName}？`, cancel: '稍后更新', confirm: '重启并更新', stopping: '正在重启…' }
    : { title: `退出 ${productName}？`, cancel: '继续使用', confirm: '退出应用', stopping: '正在退出…' };
}
export function desktopExitImpact(snapshot: DesktopExitSnapshot) {
  const { activity, drafts, downloads, updateDownloading } = snapshot;
  const items: string[] = [];
  const unknown = activity === null || drafts === null;
  if (unknown) items.push('无法确认当前活动状态');
  if (drafts?.length) items.push(`${drafts.length} 项待处理编辑将在退出后清空`);
  if (activity) {
    if (activity.tasks) items.push(`${activity.tasks} 个运行任务将停止`);
    if (activity.pendingReview) items.push(`${activity.pendingReview} 项操作或任务仍待核对，重新打开后可继续处理`);
    const { executing = 0, queued = 0, background = 0 } = activity;
    const requests = Math.max(0, activity.requests - Math.max(0, executing + queued - background));
    if (executing) items.push(`将等待 ${executing} 个数据库操作完成后退出`);
    if (queued) items.push(`${queued} 个排队操作将取消，不会发送到数据库`);
    if (requests) items.push(`${requests} 个执行请求将中断`);
    // Transactions and subscriptions are already included in the context total.
    const sessions = Math.max(0, activity.contexts - activity.transactions - activity.subscriptions);
    if (sessions) items.push(`${sessions} 个会话或游标将关闭`);
    if (activity.transactions) items.push(`${activity.transactions} 个未提交事务将回滚`);
    if (activity.subscriptions) items.push(`${activity.subscriptions} 个订阅将停止`);
  }
  if (downloads) items.push(`${downloads} 个文件下载将取消`);
  if (updateDownloading) items.push('正在下载的更新将取消');
  const note = activity?.executing || activity?.queued
    ? "已完成的写入不会撤销。未确认的写入可在重启后通过操作记录核对。" : activity && (activity.tasks || activity.requests)
    ? '已完成的写入不会撤销；中断的任务或请求，请在重新打开后核对结果。' : '';
  return { items, note, unknown };
}
