import { AppError } from "./errors.js";
import { foregroundMS } from "../shared/command-timeouts.js";

const defaults = {
  global: 12, perConnection: 4, waiting: 32, waitingPerConnection: 8,
  waitingBytes: 32 * 1024 * 1024, waitMS: 60_000,
};
interface Slot {
  connection: string;
  bytes: number;
  start(): void;
  cancel(reason: AppError): void;
}

/** Admission is independent of the HTTP lifetime. Only undispatched work can be cancelled here. */
export class CommandQueue {
  private readonly limit: typeof defaults;
  private readonly active = new Map<string, number>();
  private readonly pending: Slot[] = [];
  private waitingBytes = 0;
  private running = 0;
  private closing = false;
  private readonly work = new Set<Promise<unknown>>();
  private readonly detached = new Set<Promise<unknown>>();

  constructor(options: Partial<typeof defaults> = {}) {
    this.limit = { ...defaults, ...options };
  }
  get activity() {
    return { executing: this.running, queued: this.pending.length, background: this.detached.size };
  }
  beforeDispatch(signal?: AbortSignal) {
    if (this.closing) throw new AppError(503, "SHUTTING_DOWN", "服务正在关闭，操作未发送。");
    if (signal?.aborted) throw new AppError(409, "QUEUE_CANCELLED", "请求在执行前断开，操作未发送。");
  }
  assertIdle(cid?: string) {
    if (cid ? this.active.has(cid) || this.pending.some(slot => slot.connection === cid) : this.running || this.pending.length)
      throw new AppError(409, "OPERATIONS_ACTIVE", "数据库操作尚未完成，请等待后再试。");
  }
  private available(cid: string) {
    return this.running < this.limit.global && (this.active.get(cid) ?? 0) < this.limit.perConnection;
  }
  private pump() {
    while (!this.closing && this.running < this.limit.global) {
      // An overloaded connection must not block jobs for a different connection.
      const next = this.pending.find(slot => this.available(slot.connection));
      if (!next) break;
      next.start();
    }
  }

  private occupy(connection: string) {
    this.running++;
    this.active.set(connection, (this.active.get(connection) ?? 0) + 1);
    return () => {
      this.running--;
      const left = this.active.get(connection)! - 1;
      if (left) this.active.set(connection, left);
      else this.active.delete(connection);
      this.pump();
    };
  }

  // Transfer the current slot to a driver call that cannot be interrupted safely.
  hold(connection: string, completion: Promise<void>) {
    const release = this.occupy(connection);
    this.work.add(completion);
    const done = () => { this.work.delete(completion); release(); };
    void completion.then(done, done);
  }

  run<T>(connection: string, execute: () => Promise<T>, bytes = 0, signal?: AbortSignal): Promise<T> {
    const job = new Promise<T>((resolve, reject) => {
      this.beforeDispatch(signal);
      let timer: NodeJS.Timeout | undefined;
      const abort = () => slot.cancel(new AppError(409, "QUEUE_CANCELLED", "请求在等待期间断开，操作未发送。"));
      const remove = () => {
        const index = this.pending.indexOf(slot);
        if (index !== -1) {
          this.pending.splice(index, 1);
          this.waitingBytes -= bytes;
        }
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
      };
      const slot: Slot = {
        connection, bytes,
        cancel: error => { remove(); reject(error); },
        start: () => {
          remove();
          const release = this.occupy(connection);
          Promise.resolve().then(() => {
            this.beforeDispatch(signal);
            return execute();
          }).then(
            value => { release(); resolve(value); },
            error => { release(); reject(error); },
          );
        },
      };
      if (this.available(connection)) return slot.start();
      if (this.pending.length >= this.limit.waiting || this.waitingBytes + bytes > this.limit.waitingBytes ||
          this.pending.filter(slot => slot.connection === connection).length >= this.limit.waitingPerConnection)
        throw new AppError(429, "QUEUE_FULL", "数据库操作队列已满，本次未发送。请稍后再试。");
      this.pending.push(slot);
      this.waitingBytes += bytes;
      signal?.addEventListener("abort", abort, { once: true });
      timer = setTimeout(() => slot.cancel(new AppError(429, "QUEUE_TIMEOUT", "等待执行超时，本次未发送。")), this.limit.waitMS);
    });
    this.work.add(job);
    const done = () => this.work.delete(job);
    void job.then(done, done);
    return job;
  }

  /** The deadline finishes only the HTTP wait. The original promise owns all terminal transitions. */
  async respond<T>(job: Promise<T>, pending: () => T, waitMS = foregroundMS): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([job, new Promise<T>((resolve, reject) => {
        timer = setTimeout(() => {
          this.detached.add(job);
          const done = () => this.detached.delete(job);
          void job.then(done, done);
          try { resolve(pending()); } catch (error) { reject(error); }
        }, waitMS);
      })]);
    } finally { clearTimeout(timer); }
  }
  stop() {
    this.closing = true;
    for (const slot of [...this.pending])
      slot.cancel(new AppError(503, "SHUTTING_DOWN", "服务正在关闭，排队操作未发送。"));
  }
  async drain() {
    this.stop();
    while (this.work.size || this.detached.size) await Promise.allSettled([...this.work, ...this.detached]);
  }
}
