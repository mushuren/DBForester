import { connectionPath, pathPart } from '../../shared/api/api';
import { scalarText } from '../../shared/api/json';
import type { ReadCache } from '../../shared/api/readCache';
import type { Database, DatabaseStats } from '../../shared/types';

export type Metric = keyof DatabaseStats;
export type DatabaseView = {
  tab: 'list' | 'collections';
  search: string;
  page: number;
  pageSize: number;
  sort: 'name' | Metric;
  order: 'ascend' | 'descend';
};
export const initialView: DatabaseView = {
  tab: 'list', search: '', page: 1, pageSize: 15, sort: 'name', order: 'ascend',
};

type Metrics = Record<Metric, bigint | undefined>;
type StatsResult = { values?: Metrics; error?: string; restricted?: boolean };
const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const byName = new Intl.Collator('zh-CN', { numeric: true });

function counter(value: unknown): bigint | undefined {
  const text = scalarText(value);
  return /^\d+(?:\.0+)?$/.test(text) ? BigInt(text.split('.')[0]) : undefined;
}

function metrics(stats: DatabaseStats): Metrics {
  return {
    collections: counter(stats.collections), objects: counter(stats.objects),
    storageSize: counter(stats.storageSize), indexSize: counter(stats.indexSize),
  };
}

export function formatMetric(key: Metric, value?: bigint) {
  if (value === undefined) return '—';
  if (key === 'collections' || key === 'objects') return numberFormat.format(value);
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'];
  let scaled = Number(value), unit = 0;
  while (scaled >= 1024 && unit < units.length - 1) { scaled /= 1024; unit++; }
  return numberFormat.format(scaled) + ' ' + units[unit];
}

export function databaseRows(databases: Database[], view: DatabaseView, results: ReadonlyMap<string, StatsResult>) {
  const search = view.search.toLocaleLowerCase();
  const rows = databases.filter(row => row.name.toLocaleLowerCase().includes(search));
  const key = results.size === databases.length ? view.sort : 'name';
  const direction = key === view.sort && view.order === 'descend' ? -1 : 1;
  rows.sort((a, b) => {
    if (key === 'name') return direction * byName.compare(a.name, b.name);
    const left = results.get(a.name)?.values?.[key], right = results.get(b.name)?.values?.[key];
    if (left === right) return byName.compare(a.name, b.name);
    if (left === undefined) return 1;
    if (right === undefined) return -1;
    return left < right ? -direction : direction;
  });
  const pageSize = view.pageSize || Math.max(1, rows.length);
  const page = Math.max(1, Math.min(view.page, Math.ceil(rows.length / pageSize)));
  return { rows, page, visible: rows.slice((page - 1) * pageSize, page * pageSize) };
}

/** Subscribe only while running so a refresh cannot start every request at once. */
export class DatabaseStatsQueue {
  readonly results = new Map<string, StatsResult>();
  private waiting = new Set<string>();
  private running = new Map<string, () => void>();
  private notify?: () => void;
  private prefix: string;

  constructor(private cache: ReadCache, private scope: string, connectionId: string, databases: Database[], restriction?:string) {
    this.prefix = connectionPath(connectionId) + '/databases/';
    for (const { name, stats_allowed } of databases) {
      if (restriction || stats_allowed === false) {
        this.results.set(name, { restricted:true, error:restriction || '当前账号缺少此库的 dbStats 权限。' });
        continue;
      }
      const path = this.path(name);
      if (cache.fresh(scope, path)) {
        this.results.set(name, { values: metrics(cache.snapshot(scope, path).data as DatabaseStats) });
      } else this.waiting.add(name);
    }
  }

  private path(name: string) { return this.prefix + pathPart(name) + '/stats'; }

  start(notify: () => void) {
    this.notify = notify;
    this.pump();
  }

  stop() {
    this.notify = undefined;
    for (const [name, release] of this.running) {
      release();
      this.waiting.add(name);
    }
    this.running.clear();
  }

  prioritize(visible: Database[]) {
    const first = visible.map(db => db.name).filter(name => this.waiting.has(name));
    if (first.length) this.waiting = new Set([...first, ...this.waiting]);
  }

  retry(name: string) {
    if (!this.notify || !this.results.get(name)?.error || this.results.get(name)?.restricted) return;
    this.results.delete(name);
    this.waiting = new Set([name, ...this.waiting]);
    this.notify();
    this.pump();
  }

  private pump() {
    while (this.notify && this.running.size < 4 && this.waiting.size) {
      const name = this.waiting.values().next().value!;
      this.waiting.delete(name);
      const path = this.path(name);
      const release = this.cache.subscribe(this.scope, path, () => {
        const state = this.cache.snapshot(this.scope, path);
        // A new database list will start a fresh queue after invalidation.
        if (state.invalidated && !state.pending) this.stop();
      });
      this.running.set(name, release);
      void this.cache.ensure(this.scope, path).then(() => {
        if (this.running.get(name) !== release) return;
        this.running.delete(name);
        release();
        const { data, error } = this.cache.snapshot(this.scope, path);
        this.results.set(name, error || !data
          ? { error: error || '统计不可用' }
          : { values: metrics(data as DatabaseStats) });
        this.notify?.();
        this.pump();
      });
    }
  }
}
