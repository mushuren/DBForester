import type { Feedback } from '../../shared/api/feedback';
type Target = { id:string; updated_at?:number; runtime_revision?:number };
type Request = {id:string; revision?:number};
type Result = Request & {finishedAt?:number; elapsed?:number; data?:unknown; error?:string; feedback?:Feedback};

export class ConnectionTests {
  private results=new Map<string,Result>();
  private selected?:string;

  begin(connection: Target) {
    const request:Request={id:connection.id,revision:connection.runtime_revision??connection.updated_at};
    this.selected=request.id;
    this.results.set(request.id,request);
    return request;
  }

  finish(request:Request, response:{data:unknown; elapsed?:number}|{error:string; feedback?:Feedback}) {
    if (this.results.get(request.id)!==request) return;
    this.results.set(request.id,{...request,...response,finishedAt:Date.now()});
  }

  current(connections:Target[]) {
    const row=connections.find(c=>c.id===this.selected);
    if (!row) return;
    const result=this.results.get(row.id);
    if (result?.revision===(row.runtime_revision??row.updated_at)) return result;
  }

  prune(connections:Target[]) {
    const revisions=new Map(connections.map(c=>[c.id,c.runtime_revision??c.updated_at]));
    for (const [id,result] of this.results)
      if (!revisions.has(id) || revisions.get(id)!==result.revision) this.results.delete(id);
  }
}

export type DraftTestResult = {ok:true;version?:string;topology:string;elapsed:number};

/** Lives for one form only. The reusable result never contains a URI or driver options. */
export class DraftConnectionTest {
  private running?: AbortController;
  private success?: {at:number;result:DraftTestResult};
  constructor(private now=()=>performance.now()) {}

  invalidate() {
    this.running?.abort();
    this.running=undefined;
    this.success=undefined;
  }
  async test(request:(signal:AbortSignal)=>Promise<Omit<DraftTestResult,'elapsed'>>,reuse:boolean) {
    if(reuse && this.success && this.now()-this.success.at<60000)return this.success.result;
    this.invalidate();
    const controller=this.running=new AbortController();
    const start=this.now();
    try {
      const data=await request(controller.signal);
      controller.signal.throwIfAborted();
      if(data?.ok!==true || !data.topology)throw new Error('未收到有效的连接测试结果，请重新测试。');
      const at=this.now();
      const result={ok:data.ok,version:data.version,topology:data.topology,elapsed:Math.round(at-start)};
      this.success={at,result};
      return result;
    } finally {
      if(this.running===controller)this.running=undefined;
    }
  }
}
