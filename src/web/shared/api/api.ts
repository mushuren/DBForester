import { packageName, productName } from '../../../shared/brand';
import { operationErrorDetails, resultOutcome } from './json';
import { foregroundMS } from '../../../shared/command-timeouts';
import { changesAuthorization } from '../../../shared/permissions';
import { readCommand } from '../../../shared/command-read';
let csrfToken = '';
export function hasSession() { return !!csrfToken; }
let sessionGeneration=0;
const denialRefresh=new Map<string,number>();
export const loginGeneration=()=>sessionGeneration;
export interface StructureChange { database?:string; collection?:string }
function structureChange(body:unknown):StructureChange|undefined {
  if(!body || typeof body!=='object')return;
  const {database,command}=body as {database?:string;command?:Record<string,unknown>};
  if(!command || typeof command!=='object')return;
  const name=Object.keys(command)[0];
  if(['renameCollection','commitTransaction','applyOps'].includes(name))return {};
  if(name==='dropDatabase')return {database};
  if(name==='aggregate' && Array.isArray(command.pipeline) && command.pipeline.some(stage=>stage?.$out))return {};
  if(['create','createIndexes','dropIndexes','drop','collMod'].includes(name))
    return {database,collection:typeof command[name]==='string'?command[name]:undefined};
}
let invalidateReads:(path:string,immediate:boolean,structure?:StructureChange)=>void=()=>{};
export function onReadInvalidation(callback:typeof invalidateReads) { invalidateReads=callback; }
export function clearReadSession() { sessionGeneration++; denialRefresh.clear(); invalidateReads('',false); }
export function setCsrf(token: string) { if(token!==csrfToken)clearReadSession(); csrfToken = token; }
export class ApiError extends Error {
  constructor(message: string, public status: number, public details: unknown) { super(message); }
  get code(){return (this.details as {error?:{code?:string}}|null)?.error?.code;}
  get operationDetails() { return operationErrorDetails(this.details); }
}
function explain(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(explain).join('；');
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (obj.message) return explain(obj.message);
    if (obj.msg) return (Array.isArray(obj.loc) ? obj.loc.join('.') + ': ' : '') + explain(obj.msg);
    return '请求未完成';
  }
  return '请求未完成';
}
type Effect = 'read' | 'continuation' | 'mutation' | 'authorization';

export function invalidatePermissions(cid:string) {
  invalidateReads(connectionPath(cid)+'/permissions',true);
}
function authorizationFeedback(path:string,effect:Effect,status?:number,code?:string) {
  const base=path.match(/^\/connections\/[^/]+/)?.[0];
  if (!base) return;
  if (effect==='authorization') invalidateReads(base+'/permissions',true);
  if (code==='PERMISSION_CHANGED' || code==='CONNECTION_CHANGED' || code==='CONNECTION_NOT_FOUND' ||
      status===403 && (code==='FORBIDDEN' || path.startsWith(base+'/permissions'))) {
    invalidateReads('/connections',true);
  }
  if (status!==403 || code!=='MONGODB_ERROR' || effect==='authorization' ||
      path.startsWith(base+'/permissions')) return;
  // A denied automatic read must not create an unbounded read/probe loop.
  const now=Date.now();
  if (now-(denialRefresh.get(base)??0)<5000) return;
  denialRefresh.set(base,now);
  invalidateReads(base+'/permissions',true);
}

// Classify the original object before serialization. Unknown commands and
// other /execute routes (such as principal group plans) stay conservative.
function postEffect(path: string, body: unknown): Effect {
  if (path === '/connections/test-draft' || path.endsWith('/files/cleanup-preview')) return 'read';
  if (/^\/connections\/[^/]+\/operations\/[^/]+\/(verify|resolve|received)$/.test(path)) return 'read';
  if (!body || typeof body !== 'object') return 'mutation';
  const { command, action, kind } = body as Record<string, unknown>;
  if (/^\/connections\/[^/]+\/contexts$/.test(path)) {
    return typeof kind === 'string' && ['session', 'transaction', 'cursor', 'change_stream'].includes(kind) ? 'read' : 'mutation';
  }
  if (/^\/connections\/[^/]+\/contexts\/[^/]+\/action$/.test(path)) {
    if (action === 'next') return 'continuation';
    return typeof action === 'string' && ['refresh', 'close', 'close_cursor', 'abort'].includes(action) ? 'read' : 'mutation';
  }
  if (!/^\/connections\/[^/]+\/execute$/.test(path) || !command || typeof command !== 'object') return 'mutation';
  const name = Object.keys(command)[0];
  if (changesAuthorization(name)) return 'authorization';
  if (name === 'getMore') return 'continuation';
  if (['startSession', 'refreshSessions', 'killCursors', 'endSessions', 'abortTransaction'].includes(name)) return 'read';
  return readCommand(command, item => Object.keys(item)[0]) ? 'read' : 'mutation';
}

async function request<T>(path: string, options: RequestInit, effect: Effect, structure?:StructureChange): Promise<T> {
  const generation=sessionGeneration;
  const commandRequest = path.endsWith('/execute') || path.includes('/contexts');
  const headers = new Headers(options.headers);
  if (options.body && !(options.body instanceof FormData)) headers.set('Content-Type', 'application/json');
  if (!['GET','HEAD'].includes(options.method || 'GET') && csrfToken) headers.set('X-CSRF-Token', csrfToken);
  let response:Response;
  try {response=await fetch('/api' + path, { ...options, headers, credentials: 'same-origin' });}
  catch(error){
    // A lost command response does not prove that MongoDB made no changes.
    if (generation === sessionGeneration && commandRequest && options.method === 'POST' && effect !== 'read') invalidateReads(path, false, structure);
    if (generation === sessionGeneration && effect==='authorization') authorizationFeedback(path,effect);
    throw error;
  }
  const body = response.status === 204 ? null : await response.json().catch(() => null);
  if(generation!==sessionGeneration)throw new DOMException('已取消','AbortError');
  const read = effect === 'read' || (effect === 'continuation' && body?.cursor_read_only === true);
  if (!read && !['GET','HEAD'].includes(options.method || 'GET') && !path.startsWith('/auth/') &&
      !/\/query-(history|favorites)(\/|\?|$)/.test(path) && (response.ok || ['partial','unknown'].includes(body?.outcome))) {
    invalidateReads(path, !commandRequest,structure);
  }
  authorizationFeedback(path,effect,response.status,body?.error?.code);
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new Event('session-expired'));
    const reference = body?.operation_id && ["partial", "unknown"].includes(body.outcome)
      ? " 操作编号 " + body.operation_id : "";
    throw new ApiError(explain(body?.error?.message || '请求未完成，请检查服务连接。') + reference, response.status, body);
  }
  return body as T;
}
export function api<T = Record<string, unknown>>(path: string, options: RequestInit = {}) {
  return request<T>(path, options, 'mutation');
}
export function post<T = Record<string, unknown>>(path: string, body: unknown, signal?: AbortSignal) {
  const effect = postEffect(path, body);
  return request<T>(path, { method: 'POST', body: JSON.stringify(body), signal }, effect, effect==='read'?undefined:structureChange(body));
}
export const showOperationsEvent = `${packageName}-show-operations`;
export const operationEvent = `${packageName}-operation-changed`;

function operationId() {
  // crypto.randomUUID is unavailable on HTTP LAN origins.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (n, i) => ([4,6,8,10].includes(i) ? "-" : "") + n.toString(16).padStart(2,"0")).join("");
}

async function tracked<T>(path: string, send: (id: string) => Promise<T>, continuation = false) {
  const id = operationId(), generation = sessionGeneration;
  const notify = () => {
    if (generation === sessionGeneration && typeof window !== "undefined")
      window.dispatchEvent(new Event(operationEvent));
  };
  let changed = !continuation;
  const timer = continuation ? undefined : setTimeout(notify, 800);
  try {
    const response = await send(id);
    const value = response as Record<string, unknown> | null;
    if (continuation && !value?.operation_id) return response;
    changed = true;
    if (!value || (!continuation && value.operation_id !== id) ||
        !(value.result && typeof value.result === "object" || value.ok === true || value.id != null || value.outcome === "pending"))
      throw new Error("invalid receipt");
    const outcome = resultOutcome(response);
    if ((!outcome || outcome === "succeeded") && value.operation_id && !(value.result as {has_more?:boolean})?.has_more) {
      // Missing receipt acknowledgement keeps the duplicate guard, never resend the command.
      const base = path.match(/^\/connections\/[^/]+/)![0];
      await post(base + "/operations/" + value.operation_id + "/received", {}, AbortSignal.timeout(5000)).catch(() => {});
    }
    return response;
  } catch (error) {
    // Proxies can time out after forwarding a mutation. Only a structured service
    // rejection can establish its outcome. A continuation belongs to its original ticket.
    if (generation !== sessionGeneration || continuation ||
        (error instanceof ApiError && error.code && resultOutcome(error.details))) throw error;
    throw new ApiError("未收到写入确认。请在操作记录中核对，勿重复提交。操作编号 " + id,
      0, { operation_id: id, outcome: "unknown" });
  } finally {
    clearTimeout(timer);
    if (changed) notify();
  }
}

/** Only mutations need a durable receipt. A bulk getMore can complete a previous write. */
export function postOperation<T>(path: string, body: Record<string, unknown>) {
  const effect = postEffect(path, body);
  const decision = body.action === "abort" || Object.keys((body.command ?? {}) as object)[0] === "abortTransaction";
  if (effect === "continuation" || (effect === "read" && !decision)) {
    // Preserve the original read/cursor response. Long reads publish progress too.
    const generation = sessionGeneration;
    const notify = () => {
      if (generation === sessionGeneration && typeof window !== "undefined")
        window.dispatchEvent(new Event(operationEvent));
    };
    const timer = setTimeout(notify, foregroundMS + 500);
    const send = () => post<T>(path, body);
    const response = effect === "continuation" ? tracked(path, send, true) : send();
    return response.finally(() => clearTimeout(timer));
  }
  return tracked(path, operation_id => post<T>(path, { ...body, operation_id }));
}

export function fileOperation(path: string, options: RequestInit) {
  return tracked(path, id => api(path + "&operation_id=" + id, options));
}

export function pathPart(value: string) { return encodeURIComponent(value); }
export function connectionPath(id: string) { return '/connections/' + pathPart(id); }
export function errorText(error: unknown) {
  if (error instanceof TypeError && /failed to fetch|networkerror|load failed/i.test(error.message))
    return `无法与 ${productName} 服务通信，请检查网络和服务状态。`;
  return error instanceof Error ? error.message : typeof error==='string' ? error : '请求未完成';
}
export { pretty, parseJson, rowsFrom } from './json';
export function listFrom<T>(value: unknown, key: string): T[] {
 if (Array.isArray(value)) return value as T[];
 const v = value as Record<string, unknown> | null;
 return Array.isArray(v?.[key]) ? v[key] as T[] : [];
}
