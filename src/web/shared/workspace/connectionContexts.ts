import type { Confirmation } from '../../../shared/contracts';
import type { ContextStatus, Execution } from '../types';

export type OwnedContext = ContextStatus & { state: 'active' | 'unknown' | 'expired' };
type CreateContext = { kind: ContextStatus['kind']; database: string; collection?: string; pipeline?: unknown };
export interface ContextTransport {
  create(body: CreateContext): Promise<Execution>;
  action(id: string, action: string, confirmation?: Confirmation): Promise<Execution>;
  releaseTransaction?(id:string): Confirmation | undefined;
  status(): Promise<{ contexts: ContextStatus[] }>;
}
/** Owns only IDs created by this workbench, never all contexts of an account. */
export class ConnectionContexts {
  private rows: OwnedContext[] = [];
  private listeners = new Set<() => void>();
  private pending = new Set<Promise<unknown>>();
  private closed = false;
  private leaving = false;
  private checking?: Promise<void>;
  private checkRevision = 0;
  private invalidateCheck() { this.checkRevision++; this.checking = undefined; }
  // An acknowledgement lost in transit cannot be recovered from an empty context list.
  uncertain(id: string) {
    this.invalidateCheck();
    this.rows = this.rows.map(c => c.id === id && c.kind === 'transaction'
      ? { ...c, transaction_active:false, transaction_state:'unknown', state:'unknown' } : c);
    this.emit();
  }
  canRun(id:string) {
    const row = this.rows.find(c=>c.id===id);
    // A pasted id from another workbench is checked by the server.
    return !row || (row.state === 'active' && (row.kind !== 'transaction' || row.transaction_active));
  }
  private version = 0;
  selected = '';
  targetDatabase = '';
  select(id:string, fallbackDatabase='') {
    if(this.closed)return;
    if(this.selected!==id){this.selected=id;this.targetDatabase=this.rows.find(c=>c.id===id)?.database||fallbackDatabase;this.emit();}
  }
  setTarget(database:string) { if(!this.closed){this.targetDatabase=database;this.emit();} }
  constructor(private transport: ContextTransport) {}
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.version;
  private emit() { this.version++; this.listeners.forEach(l => l()); }
  get contexts() { return this.rows; }
  get busy() { return this.pending.size > 0; }
  get hasLive() { return this.busy || this.rows.some(c => c.state !== 'expired'); }
  owns(id: string) { return this.rows.some(c => c.id === id); }
  track<T>(request: Promise<T>) {
    this.pending.add(request); this.emit();
    void request.then(() => this.pending.delete(request), () => this.pending.delete(request)).then(() => this.emit());
    return request;
  }
  async register(id: string, kind: ContextStatus['kind'], database: string, collection?: string) {
    if (this.closed || this.leaving) {
      try { await this.transport.action(id, 'close', kind==='transaction' ? this.transport.releaseTransaction?.(id) : undefined); return; }
      catch { this.rows = [...this.rows, { id, kind, database, origin_database: database, collection, cursor_open: false, transaction_active: kind === 'transaction', expires_at: Date.now()+300000, state: 'unknown' }]; this.emit(); throw new Error('迟到的上下文未能关闭，请核对连接。'); }
    }
    if (!this.owns(id)) this.rows = [...this.rows, { id, kind, database, origin_database: database, collection,
      cursor_open: kind === 'cursor' || kind === 'change_stream', transaction_active: kind === 'transaction',
      expires_at: Date.now() + 300000, state: 'active' }];
    this.emit();
    void this.refresh();
  }
  create(body: CreateContext) {
    if (this.closed || this.leaving) return Promise.reject(new Error('工作区正在关闭。'));
    return this.track((async () => {
      const response = await this.transport.create(body);
      if (!response.context_id) throw new Error('未返回上下文 ID。');
      await this.register(response.context_id, body.kind, body.database, body.collection);
      return response;
    })());
  }
  action(id: string, action: string, confirmation?: Confirmation) {
    if (this.closed || this.leaving) return Promise.reject(new Error('工作区正在关闭。'));
    return this.track((async () => {
      try {
        if (action !== 'close' && !this.canRun(id)) throw new Error('上下文已结束或待核对。');
        const response = await this.transport.action(id, action, confirmation);
        this.invalidateCheck();
        if (!response.context_id && ['close', 'abort', 'commit'].includes(action)) this.remove(id);
        await this.refresh();
        return response;
      } catch (error) {
        this.invalidateCheck();
        const issue = error as { status?: number; details?: {outcome?:string} };
        if ([404, 410].includes(Number(issue.status))) this.expire(id);
        else if (['commit','abort'].includes(action) && (!issue.status || issue.details?.outcome === 'unknown')) this.uncertain(id);
        else { this.rows = this.rows.map(c => c.id === id ? { ...c, state: 'unknown' } : c); this.emit(); }
        throw error;
      }
    })());
  }
  remove(id: string) { this.rows = this.rows.filter(c => c.id !== id); this.emit(); }
  expire(id: string) { this.rows = this.rows.map(c => c.id === id ? { ...c, state: 'expired', cursor_open: false, transaction_active: false } : c); this.emit(); }
  refresh(): Promise<void> {
    if (this.closed || !this.rows.length) return Promise.resolve();
    if (this.checking) return this.checking;
    const revision = ++this.checkRevision;
    const ids = new Set(this.rows.map(c=>c.id));
    this.checking = (async () => {
      try {
        const status = await this.transport.status();
        if (this.closed || revision !== this.checkRevision) return;
        this.rows = this.rows.map(c => {
          if (!ids.has(c.id) || c.state === 'expired' || c.transaction_state === 'unknown') return c;
          const live = status.contexts.find(v => v.id === c.id);
          if (!live) return { ...c, state:'expired', cursor_open:false, transaction_active:false };
          if (live.kind === 'transaction') {
            if (live.transaction_state === 'unknown' || live.transaction_state === 'ending')
              return { ...live, state:'unknown' };
            if (!live.transaction_active || live.transaction_state === 'ended')
              return { ...live, state:'expired', cursor_open:false };
          }
          return { ...live, state:'active' };
        });
      } catch {
        if (!this.closed && revision === this.checkRevision) this.rows = this.rows.map(c => c.state === 'expired' ? c : { ...c, state: 'unknown' });
      } finally { if (revision === this.checkRevision) { this.checking = undefined; this.emit(); } }
    })();
    return this.checking;
  }
  async release() {
    this.leaving = true;
    try {
      await Promise.allSettled([...this.pending]);
      const results = await Promise.allSettled(this.rows.filter(c => c.state !== 'expired').map(async c => {
        try { await this.transport.action(c.id, 'close', c.kind==='transaction' ? this.transport.releaseTransaction?.(c.id) : undefined); this.remove(c.id); }
        catch (error) {
          if ([404, 410].includes(Number((error as { status?: number }).status))) this.remove(c.id);
          else throw error;
        }
      }));
      if (results.some(r => r.status === 'rejected')) throw new Error('部分上下文未能关闭，请检查连接后重试。');
      this.rows = []; this.selected='';this.targetDatabase='';this.emit();
    } finally { this.leaving = false; }
  }
  dispose() { this.closed = true; void this.release().catch(() => {}); }
}
