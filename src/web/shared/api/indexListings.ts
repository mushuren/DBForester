import type { Execution, JsonObject } from '../types';
import { ApiError, rowsFrom } from './api';
import { failureSnapshot, type Feedback } from './feedback';

export interface IndexSnapshot {
  data?: JsonObject[];
  contextId?: string;
  error?: string;
  feedback?: Feedback;
  loading: boolean;
  incomplete?: boolean;
  revision: number;
}

export function autoListIndexes(permission:string, type?:string) {
  return permission==='available' && (type==='collection' || type==='timeseries');
}

// A page and a tree node may share a cursor. Only the last observer releases it.
export class IndexListing {
  private listeners=new Set<()=>void>();
  private state:IndexSnapshot={loading:false,revision:0};
  private serial=0;
  private loadedAt=0;
  private request?:Promise<void>;
  constructor(private read:(id?:string)=>Promise<Execution>,private close:(id:string)=>void) {}
  snapshot=()=>this.state;
  get observed(){return !!this.listeners.size;}
  subscribe=(fn:()=>void)=>{
    this.listeners.add(fn);
    return ()=>{
      this.listeners.delete(fn);
      queueMicrotask(()=>{if(!this.observed) this.closeCursor();});
    };
  };
  private publish(state:IndexSnapshot){
    this.state=state;
    this.listeners.forEach(fn=>fn());
  }
  closeCursor=()=>{
    const {contextId,loading}=this.state;
    if(!contextId&&!loading)return;
    this.serial++;
    this.request=undefined;
    if(contextId)this.close(contextId);
    this.loadedAt=0;
    this.publish({...this.state,contextId:undefined,incomplete:!!this.state.data,loading:false});
  };
  invalidate=()=>{
    this.closeCursor();
    this.loadedAt=0;
    this.publish({loading:false,revision:this.state.revision+1});
  };
  load=(mode:'ensure'|'refresh'|'next'='ensure')=>{
    if(!this.observed)return;
    if(this.request)return this.request;
    if(mode==='ensure' && this.loadedAt && Date.now()-this.loadedAt<30000)return;
    const previous=this.state;
    const cursor=mode==='next'?previous.contextId:undefined;
    if(mode==='next'&&!cursor)return;
    if(!cursor && previous.contextId)this.close(previous.contextId);
    const serial=++this.serial;
    const revision=previous.revision;
    this.publish({revision,data:previous.data,loading:true,contextId:cursor});
    this.request=Promise.resolve().then(async()=>{
      if(serial!==this.serial)return;
      try {
        const result=await this.read(cursor);
        if(serial!==this.serial){
          if(result.context_id && result.context_id!==cursor)this.close(result.context_id);
          return;
        }
        const batch=rowsFrom(result.result??result);
        const data=cursor ? [...new Map([...(previous.data??[]),...batch].map(row=>[String(row.name),row])).values()] : batch;
        this.loadedAt=Date.now();
        this.publish({revision,loading:false,data,contextId:result.context_id});
      }catch(error) {
        if(serial!==this.serial)return;
        if(cursor)this.close(cursor);
        this.loadedAt=0;
        const data=error instanceof ApiError && (error.status===403||error.status===401)?undefined:previous.data;
        this.publish({revision,data,loading:false,incomplete:!!data,...failureSnapshot(error,cursor?'next':'listIndexes')});
      }finally{
        if(this.serial===serial)this.request=undefined;
      }
    });
    return this.request;
  };
}

export const listings=new Map<string,IndexListing>();
export function invalidateIndexes(connection?:string,database?:string,collection?:string) {
  for(const [key,listing] of listings){
    const [id,db,name]=JSON.parse(key);
    if(connection&&connection!==id || database&&database!==db || collection&&collection!==name)continue;
    if(listing.observed) listing.invalidate();
    else { listing.closeCursor(); listings.delete(key); }
  }
}
