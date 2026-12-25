import type { PendingEditSummary } from '../../../shared/pending-edits';
import { draftComparison } from './draftComparison';
export interface DraftFieldKey { key: string; jsonPaths?: readonly string[] }
export interface DraftGroup {
  id: string; scope: string; page: string; fields: DraftFieldKey[];
  summary: PendingEditSummary; locator: Record<string, string>;
  include: boolean; privateChanged: boolean; volatile: boolean;
}
interface RegisteredGroup extends DraftGroup { instance: number; review?: boolean }
interface CapturedField { key: string; instance: number; serialized: string }
/** Login-lifetime, bounded memory only. No browser storage or persistence. */
export class DraftStore {
  private entries = new Map<string, { value: unknown; baseline: string; bytes: number; instance: number }>();
  private groups = new Map<string, RegisteredGroup>();
  private reviewers = new Map<string, Set<(group: DraftGroup) => boolean>>();
  private listeners = new Set<() => void>();
  private version = 0;
  private serial = 0;
  generation = 0;
  private allowedScopes: Set<string> | undefined;
  accepts(key: string) {
    if (!this.allowedScopes) return true;
    try { return this.allowedScopes.has(JSON.stringify((JSON.parse(key.slice(0, key.indexOf('\u001f'))) as unknown[]).slice(0, 6))); } catch { return false; }
  }
  constructor(readonly maxBytes = 16 * 1024 * 1024, readonly maxEntries = 1000) {}
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.version;
  private emit() { this.version++; this.listeners.forEach(listener => listener()); }
  read<T>(key: string, fallback: T): T { return this.entries.has(key) ? this.entries.get(key)!.value as T : fallback; }
  baseline<T>(key: string, fallback: T): T { const entry = this.entries.get(key); return entry ? (entry.baseline ? JSON.parse(entry.baseline) : undefined) as T : fallback; }
  /** Validate every member of a new editor before publishing any of it. */
  initialize(fields: {key:string; value:unknown; private?:boolean}[]) {
    const next = new Map(this.entries);
    let serial = this.serial;
    for (const {key,value,private:local} of fields) {
      if (!this.accepts(key)) return false;
      if (local) { next.delete(key); continue; }
      const baseline = JSON.stringify(value) ?? '';
      const bytes = 2 * (key.length + 2 * baseline.length);
      next.set(key,{ value, baseline, bytes, instance:++serial });
    }
    if (next.size > this.maxEntries || [...next.values()].reduce((n,e)=>n+e.bytes,0) > this.maxBytes)
      return false;
    this.entries = next;
    this.serial = serial;
    for (const [id, group] of this.groups)
      if (group.fields.some(f=>fields.some(field=>field.key===f.key)) && !this.groupChanged(group)) this.groups.delete(id);
    this.emit();
    return true;
  }
  set<T>(key: string, value: T, initial: T, saved = false): boolean {
    if (!this.accepts(key)) return false;
    const serialized = JSON.stringify(value) ?? '';
    const previous = this.entries.get(key);
    const baseline = saved ? serialized : previous?.baseline ?? (JSON.stringify(initial) ?? '');
    const bytes = 2 * (key.length + serialized.length + Math.max(baseline.length,serialized.length));
    const size = [...this.entries.values()].reduce((n, entry) => n + entry.bytes, 0) - (previous?.bytes ?? 0) + bytes;
    if (size > this.maxBytes || (!previous && this.entries.size >= this.maxEntries)) return false;
    this.entries.set(key, { value, baseline, bytes, instance: !previous || saved ? ++this.serial : previous.instance });
    if (saved) for (const [id, group] of this.groups) if (group.fields.some(field => field.key === key) && !this.groupChanged(group)) this.groups.delete(id);
    this.emit(); return true;
  }
  delete(key: string) { if (this.entries.delete(key)) this.emit(); }
  removeScope(scope: string) {
    for (const key of this.entries.keys()) if (key.startsWith(scope + '\u001f')) this.entries.delete(key);
    for (const [id, group] of this.groups) if (group.scope === scope) this.groups.delete(id);
    this.emit();
  }
  get dirty() { return [...this.entries.values()].some(entry => (JSON.stringify(entry.value) ?? '') !== entry.baseline); }
  hasDirty(prefix: string) { return [...this.entries].some(([key, entry]) => key.startsWith(prefix) && (JSON.stringify(entry.value) ?? '') !== entry.baseline); }
  changed(field: DraftFieldKey) {
    const entry = this.entries.get(field.key);
    if (!entry || (JSON.stringify(entry.value) ?? '') === entry.baseline) return false;
    const baseline = entry.baseline ? JSON.parse(entry.baseline) : undefined;
    return draftComparison(entry.value, field.jsonPaths) !== draftComparison(baseline, field.jsonPaths);
  }
  capture(fields: DraftFieldKey[]) {
    const generation = this.generation;
    const snapshot: CapturedField[] = fields.flatMap(field => {
      const entry = this.entries.get(field.key);
      return entry ? [{ key: field.key, instance: entry.instance, serialized: JSON.stringify(entry.value) ?? '' }] : [];
    });
    return () => {
      if (generation !== this.generation) return;
      for (const field of snapshot) {
        const entry = this.entries.get(field.key);
        if (entry?.instance !== field.instance || !this.accepts(field.key)) continue;
        entry.baseline = field.serialized;
        const length=(JSON.stringify(entry.value)??"").length;
        entry.bytes=2*(field.key.length+length+Math.max(length,entry.baseline.length));
      }
      this.emit();
    };
  }
  private groupChanged(group: DraftGroup) { return group.privateChanged || group.fields.some(field => this.changed(field)); }
  registerGroup(group: DraftGroup) {
    if (!this.accepts(group.id)) return;
    const old = this.groups.get(group.id);
    if (!old && !group.include) return;
    if (!old && this.groups.size >= this.maxEntries) return;
    const next: RegisteredGroup = { ...group, instance: old?.instance ?? ++this.serial, review: old?.review };
    if (JSON.stringify(old) !== JSON.stringify(next)) { this.groups.set(group.id, next); this.emit(); }
  }
  releaseGroup(id: string) {
    const group = this.groups.get(id);
    if (!group) return;
    if (group.volatile) this.groups.delete(id);
    else { group.privateChanged = false; }
    this.emit();
  }
  forgetGroup(id: string) { if (this.groups.delete(id)) this.emit(); }
  pendingSnapshot = () => JSON.stringify(this.pending());
  pending(): PendingEditSummary[] {
    return [...this.groups.values()].filter(group => group.review || group.include && this.groupChanged(group))
      .map(group => ({ ...group.summary, status: group.review ? 'review' : 'pending' }));
  }
  group(id: string) { return this.pending().some(item => item.id === id) ? this.groups.get(id) : undefined; }
  completion(id: string) {
    const generation = this.generation, instance = this.groups.get(id)?.instance;
    return (review: boolean) => {
      const group = this.groups.get(id);
      if (!group || generation !== this.generation || group.instance !== instance) return;
      group.review = review; this.emit();
    };
  }
  hasUncachedEdits(exceptId: string) {
    return [...this.groups.values()].some(group => group.id !== exceptId && (group.privateChanged || group.volatile && this.groupChanged(group)));
  }
  registerReviewer(scope: string, handler: (group: DraftGroup) => boolean) {
    const handlers = this.reviewers.get(scope) ?? new Set();
    handlers.add(handler); this.reviewers.set(scope, handlers); this.emit();
    return () => { handlers.delete(handler); if (!handlers.size) this.reviewers.delete(scope); };
  }
  async review(id: string, timeout = 5000): Promise<boolean> {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      const group = this.group(id);
      if (!group) return false;
      for (const handler of this.reviewers.get(group.scope) ?? []) if (handler(group)) return true;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    return false;
  }
  prune(allowedScopes: Set<string>) {
    this.allowedScopes = allowedScopes;
    for (const key of this.entries.keys()) if (!this.accepts(key)) this.entries.delete(key);
    for (const key of this.groups.keys()) if (!this.accepts(key)) this.groups.delete(key);
    this.emit();
  }
  clear() { this.generation++; this.allowedScopes = undefined; this.entries.clear(); this.groups.clear(); this.emit(); }
}
