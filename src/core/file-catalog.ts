import type { Application } from "./application.js";
import type { Store, Task } from "./store.js";
import { flags } from "./tool-options.js";
import type { Member } from "../shared/contracts.js";
import type { FileOrigin, ManagedFile } from "../shared/managed-files.js";

export const fileJoin=" FROM files f LEFT JOIN file_sources s ON s.file_id=f.id ";

export function taskReferences(store:Store,cid:string) {
  const jobs=new Map<string,string>();
  const rows=store.all(`SELECT id,payload FROM tasks WHERE connection_id=? AND kind='tool'
    AND state IN ('queued','running','cancelling','unknown','needs_verification','needs_recovery')`,cid);
  for(const row of rows){
    const task=JSON.parse(row.payload) as Task, options=task.spec?.options;
    for(const id of [task.spec?.input_file_id,options?.manifest_file_id,
      ...Object.keys(flags.file_flags).map(key=>options?.[key]),...(task.artifacts??[]).map((a:any)=>typeof a==='string'?a:a?.id??a?.file_id)]){
      if(typeof id==='string')jobs.set(id,row.id);
    }
    jobs.set(row.id,row.id);
  }
  return jobs;
}

export async function visibleFiles(app:Application,cid:string,member:Member,ids:string[]):Promise<ManagedFile[]> {
  if(!ids.length)return [];
  const {store,files}=app;
  const rows=store.all(`SELECT f.id,f.name,f.kind,f.size,f.created_at,s.purpose,s.snapshot,s.generated_at,s.parent_id,s.parent_connection_id,
    m.username creator ${fileJoin} LEFT JOIN members m ON m.id=f.actor_id
    WHERE f.connection_id=? AND f.id IN (SELECT value FROM json_each(?))`,cid,JSON.stringify(ids));
  const ordered=new Map(rows.map(row=>[row.id,row]));
  const unavailable=new Set<string>();
  // Bound open handles when the catalog is on a slow volume.
  for(let i=0;i<rows.length;i+=8)await Promise.all(rows.slice(i,i+8).map(async r=>{
    try{await files.resolve(cid,r.id);}catch{unavailable.add(r.id);}
  }));
  const actor=store.member(member.id);
  if(!actor||actor.disabled||store.role(actor,cid)!=='admin')return [];
  const references=taskReferences(store,cid);
  const allowed=(id:string)=>store.role(actor,id)==='admin';
  return ids.flatMap(id=>{
    const row=ordered.get(id);
    if(!row)return [];
    const raw:FileOrigin|undefined=row.snapshot?JSON.parse(row.snapshot):undefined;
    const restricted=!!raw&&!allowed(raw.connection_id);
    const job=references.get(id)??(raw?.connection_id===cid&&raw.job_id?references.get(raw.job_id):undefined);
    return [{
      id,name:row.name,size:row.size,kind:row.kind,created_at:row.created_at,creator:row.creator,
      purpose:row.purpose??'other',generated_at:row.generated_at??undefined,
      ...(restricted?{restricted:true}:{origin:raw}),
      ...(row.parent_connection_id&&allowed(row.parent_connection_id)?{
        parent_connection_id:row.parent_connection_id,parent_id:row.parent_id}:{}),
      unavailable:unavailable.has(id)?'文件缺失、已变化或不可读取':undefined,
      blocked:files.usage(id)??(job?'任务 '+job.slice(0,8)+' 正在使用或等待核对':undefined),
    }];
  });
}
