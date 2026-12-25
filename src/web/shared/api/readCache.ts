import { failureSnapshot, type Feedback } from './feedback';
export interface ReadState<T = unknown> {
  data:T|undefined; error:string; feedback?:Feedback; pending:boolean; updatedAt:number; invalidated:boolean;
}
type Entry = {state:ReadState;listeners:Set<()=>void>;request?:AbortController;promise?:Promise<void>;generation:number;retired:boolean};
export function isMetadataPath(path:string):boolean {
  return /\/(?:databases|collections|capabilities|databases\/[^/]+\/stats)(?:\?|$)/.test(path);
}
const permissionPath = (path:string) => /^\/connections\/[^/]+\/permissions(?:\?|$)/.test(path);
export function readFreshness(path:string):number {
  if (path === '/catalog') return Infinity;
  if (permissionPath(path)) return 60_000;
  return isMetadataPath(path) ? 30_000 : 0;
}
export function mutationAffects(path:string,candidate:string):boolean {
  if(path==='/connections/order')return candidate==='/connections';
  const connection=path.match(/^\/connections\/([^/]+)/)?.[1];
  if(path==='/connections'||/^\/connections\/[^/]+$/.test(path))return candidate==='/connections'||!!connection&&candidate.startsWith('/connections/'+connection+'/');
  if (permissionPath(candidate)) {
    if (path.startsWith('/members')) return true;
    if (!connection || !candidate.startsWith('/connections/'+connection+'/')) return false;
    return permissionPath(path) || /\/(test|grants)$/.test(path) || /\/principal-groups\/plans\/[^/]+\/execute$/.test(path);
  }
  if (isMetadataPath(candidate) && (permissionPath(path) || path.endsWith('/grants') || path.startsWith('/members')))
    return path.startsWith('/members') || !!connection && candidate.startsWith('/connections/'+connection+'/');
  if (permissionPath(path)) return false;
  if(path.startsWith('/members'))return candidate==='/connections'||candidate.startsWith('/members')||candidate.endsWith('/grants');
  if(path.endsWith('/grants'))return candidate===path||candidate==='/connections';
  if(path.endsWith('/execute'))return !!connection&&candidate.startsWith('/connections/'+connection+'/')&&isMetadataPath(candidate);
  return !!connection&&candidate.startsWith('/connections/'+connection+'/');
}
/** GET only. Stable entries also support StrictMode's effect replay. */
export class ReadCache {
  private entries = new Map<string,Entry>();
  private fetcher:(path:string,signal:AbortSignal)=>Promise<unknown>;
  private now:()=>number;
  constructor(fetcher:(path:string,signal:AbortSignal)=>Promise<unknown>,now=Date.now) {this.fetcher=fetcher;this.now=now;}
  private key(scope:string,path:string) { return JSON.stringify([scope,path]); }
  private entry(scope:string,path:string):Entry {
    const key=this.key(scope,path); let entry=this.entries.get(key);
    if (!entry) {
      entry={state:{data:undefined,error:'',pending:false,updatedAt:0,invalidated:true},listeners:new Set(),generation:0,retired:false};
      // Permission paths can change on every keystroke. Bound dormant projections
      // without evicting mounted views or interrupting shared in-flight reads.
      if ((permissionPath(path)||isMetadataPath(path)) && this.entries.size >= 64) {
        for (const [id, item] of this.entries) {
          if (!item.listeners.size && !item.request && (permissionPath(path)?permissionPath(JSON.parse(id)[1]):isMetadataPath(JSON.parse(id)[1]))) {
            this.entries.delete(id);
            break;
          }
        }
      }
      this.entries.set(key,entry);
    }
    return entry;
  }
  // Read an already expanded branch during local search without allocating a cache entry.
  peek<T>(scope:string,path:string) {
    const state=this.entries.get(this.key(scope,path))?.state;
    if(!state||state.invalidated||state.error||!this.fresh(scope,path))return;
    return state.data as T|undefined;
  }
  snapshot(scope:string,path:string) { return this.entry(scope,path).state; }
  remaining(scope:string,path:string,staleTime=readFreshness(path)) {
    const state=this.snapshot(scope,path);
    if (state.invalidated || state.error || state.data===undefined) return 0;
    const ttl = permissionPath(path) ? (state.data as {cache_for_ms?:number})?.cache_for_ms : undefined;
    const lifetime = typeof ttl==='number' ? Math.min(staleTime,ttl) : staleTime;
    return Math.max(0,lifetime - (this.now() - state.updatedAt));
  }
  fresh(scope:string,path:string,staleTime=readFreshness(path)) {
    return this.remaining(scope,path,staleTime)>0;
  }
  subscribe(scope:string,path:string,listener:()=>void) {
    const entry=this.entry(scope,path); entry.retired=false; entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
      if (!entry.listeners.size && entry.request) this.cancel(entry);
      if (!entry.listeners.size && entry.retired) this.entries.delete(this.key(scope,path));
    };
  }
  private publish(entry:Entry,state:ReadState) {
    entry.state=state;
    for (const listener of [...entry.listeners]) listener();
  }
  private cancel(entry:Entry) {
    entry.generation++; entry.request?.abort(); entry.request=undefined; entry.promise=undefined;
    entry.state={...entry.state,pending:false};
  }
  ensure(scope:string,path:string,staleTime=readFreshness(path),requestPath=path):Promise<void> {
    if (path.startsWith('/auth/')) throw new Error('Authentication cannot use the read cache');
    const entry=this.entry(scope,path); entry.retired=false;
    if (entry.promise) return entry.promise;
    if (this.fresh(scope,path,staleTime)) return Promise.resolve();
    const request=new AbortController(), generation=++entry.generation;
    entry.request=request;
    entry.promise=Promise.resolve().then(()=>this.fetcher(requestPath,request.signal)).then(data=>{
      if (request.signal.aborted || generation!==entry.generation) return;
      this.publish(entry,{data,error:'',pending:false,updatedAt:this.now(),invalidated:false});
    }).catch(error=>{
      if (request.signal.aborted || generation!==entry.generation) return;
      this.publish(entry,{...entry.state,...failureSnapshot(error),pending:false,invalidated:false});
    }).finally(()=>{
      if (generation===entry.generation) { entry.request=undefined; entry.promise=undefined; }
    });
    this.publish(entry,{...entry.state,error:'',feedback:undefined,pending:true});
    return entry.promise;
  }
  invalidate(predicate:(path:string,scope:string)=>boolean,immediate=false,discard=false) {
    for (const [key,entry] of this.entries) {
      const [scope,path]=JSON.parse(key) as [string,string];
      if (!predicate(path,scope)) continue;
      this.cancel(entry); this.publish(entry,discard ?
        {data:undefined,error:'',pending:false,updatedAt:0,invalidated:true} : {...entry.state,invalidated:true});
      if (immediate && entry.listeners.size) {
        const generation=entry.generation;
        setTimeout(()=>{if(generation===entry.generation&&entry.listeners.size&&entry.state.invalidated)void this.ensure(scope,path);},0);
      }
    }
  }
  clear(scope?:string) {
    for (const [key,entry] of this.entries) {
      if (scope!==undefined && (JSON.parse(key) as string[])[0]!==scope) continue;
      this.cancel(entry); entry.retired=true;
      this.publish(entry,{data:undefined,error:'',pending:false,updatedAt:0,invalidated:true});
      if (!entry.listeners.size) this.entries.delete(key);
    }
  }
  get size() { return this.entries.size; }
}
