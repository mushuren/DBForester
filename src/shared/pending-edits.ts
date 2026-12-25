/** Display-only metadata. Never include form values, credentials or command bodies. */
export interface PendingEditSummary {
  id: string;
  page: string;
  pageLabel: string;
  label: string;
  connectionId?: string;
  connectionName?: string;
  database?: string;
  collection?: string;
  status: 'pending' | 'review';
}
export function pendingEditDescription(item: PendingEditSummary) {
  return [item.pageLabel, item.connectionName, [item.database, item.collection].filter(Boolean).join('.'), item.label].filter(Boolean).join(' · ');
}
export function validPendingSummaries(value: unknown): value is PendingEditSummary[] {
  return Array.isArray(value) && value.length <= 1000 && value.every(item =>
    item && typeof item === 'object' && ['id', 'page', 'pageLabel', 'label'].every(key => typeof item[key] === 'string' && item[key].length <= 8192)
    && ['connectionId', 'connectionName', 'database', 'collection'].every(key => item[key] === undefined || typeof item[key] === 'string' && item[key].length <= 8192)
    && (item.status === 'pending' || item.status === 'review')
    && Object.keys(item).every(key => ['id','page','pageLabel','label','connectionId','connectionName','database','collection','status'].includes(key)));
}
