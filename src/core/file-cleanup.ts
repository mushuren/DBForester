import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { review } from "../shared/confirmation.js";
import type { Confirmation,Member } from "../shared/contracts.js";
import type { CleanupResult,FileCategory,ManagedFile,RemovalInventory } from "../shared/managed-files.js";
import { fileCategory } from "../shared/managed-files.js";
import { id,now,type Store } from "./store.js";
import { AppError } from "./errors.js";
import type { Application } from "./application.js";
import { fileJoin,visibleFiles } from "./file-catalog.js";
import { requireConfirmation } from "./confirmation.js";

interface PhysicalFile {id:string;relative_path:string;size:number;kind:string;purpose:ManagedFile["purpose"];snapshot?:string}
type Check = () => Member;
export function fileInventory(store:Store,cid:string){
  const rows=store.all<PhysicalFile>(`SELECT f.id,f.name,f.size,f.kind,f.relative_path,f.created_at,s.purpose,s.snapshot,
    s.parent_id,s.parent_connection_id,s.generated_at ${fileJoin} WHERE f.connection_id=? ORDER BY f.id`,cid);
  const hash=createHash('sha256');
  const groups=new Map<FileCategory,{category:FileCategory;count:number;bytes:number}>();
  let bytes=0;
  for(const row of rows) {
    hash.update(JSON.stringify(row));
    const category=fileCategory({kind:row.kind,purpose:row.purpose??"other"});
    const group=groups.get(category)??{category,count:0,bytes:0};
    group.count++;
    group.bytes+=row.size;
    bytes+=row.size;
    groups.set(category,group);
  }
  return {rows,summary:{count:rows.length,bytes,groups:[...groups.values()],digest:hash.digest('hex')}};
}

function managedPath(root:string,row:{id:string;relative_path:string}){
  if(row.id!==row.relative_path||!/^[a-f0-9-]{36}$/.test(row.id))throw new AppError(403,"FILE_PATH","文件路径无效。");
  return path.join(root,row.id);
}
async function physicalState(file:string) {
  try {
    const stat=await fs.lstat(file,{bigint:true});
    if(!stat.isFile())return "invalid";
    return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');
  } catch(e){return (e as NodeJS.ErrnoException).code==="ENOENT"?"missing":"unavailable";}
}

function checkPairs(rows:Record<string,any>[],selected:ManagedFile[]) {
  const choices=new Set(selected.map(file=>file.id));
  const pairs=new Map<string,string[]>();
  for(const row of rows){
    const origin=row.snapshot&&JSON.parse(row.snapshot);
    if(!origin?.paired||!origin.job_id)continue;
    const ids=pairs.get(origin.job_id)??[];
    ids.push(row.id);
    pairs.set(origin.job_id,ids);
  }
  for(const file of selected){
    if(file.blocked||!file.origin?.paired||!file.origin.job_id)continue;
    const related=pairs.get(file.origin.job_id)?.filter(id=>!choices.has(id))??[];
    if(related.length)file.blocked="请同时核对同一分片备份的归档和清单，关联文件 "+related.map(i=>i.slice(0,8)).join("、");
  }
}

async function prepare(app:Application,cid:string,ids:string[],check:Check) {
  const member=check();
  if(!ids.length||new Set(ids).size!==ids.length)throw new AppError(422,'FILE_SELECTION','请选择不重复的文件。');
  const {rows,summary}=fileInventory(app.store,cid);
  const chosen=new Set(ids);
  const matched=rows.filter(row=>chosen.has(row.id));
  if(matched.length!==ids.length)throw new AppError(409,'FILE_CHANGED','所选文件已变化，请刷新后重新核对。');
  const files=await visibleFiles(app,cid,member,matched.map(row=>row.id));
  check();
  const states=new Map<string,string>();
  for(const row of matched)states.set(row.id,await physicalState(managedPath(app.files.root,row)));
  const connection=app.store.access(check(),cid,'admin').connection;
  if(files.length!==ids.length)throw new AppError(409,'FILE_CHANGED','文件或权限已变化，请刷新后重新核对。');
  for(const file of files){
    const state=states.get(file.id);
    if(state==="invalid"||state==="unavailable")file.blocked="无法安全核对文件，请检查磁盘及文件权限。";
    if(file.unavailable&&state!=="missing")file.blocked=file.unavailable;
    if(state==="missing")file.unavailable="文件已缺失，本次只清理记录。";
  }
  checkPairs(rows,files);
  const bytes=files.reduce((n,f)=>n+f.size,0);
  const rule=files.some(f=>f.blocked)?undefined:review(connection,
    ["file.delete",member.id,connection.updated_at,summary.digest,[...states]],"永久删除文件",["连接名称",connection.name],
    {danger:true,fullDelete:true,detail:"仅移除服务端所选文件，任务历史、日志摘要和操作审计继续保留。"});
  return {preview:{files,bytes,rule},states,matched};
}

export async function previewCleanup(app:Application,cid:string,ids:string[],check:Check){
  return app.files.withConnections([cid],async()=>(await prepare(app,cid,ids,check)).preview);
}

interface Removal {
  file_id:string;connection_id:string;actor_id:string;size:number;batch_id:string;batch_count:number;batch_bytes:number;
}

function finish(store:Store,item:Removal,state:"deleted"|"failed"|"unknown"|"missing",absent:boolean) {
  store.transaction(()=>{
    if(absent)store.run('DELETE FROM files WHERE connection_id=? AND id=?',item.connection_id,item.file_id);
    store.run("UPDATE file_removals SET status=? WHERE file_id=?",state,item.file_id);
    store.audit(item.actor_id,item.connection_id,"file.delete",null,
      state==="deleted"||state==="missing"?"succeeded":state,{file_event:JSON.stringify({
        file_id:item.file_id,bytes:item.size,batch_id:item.batch_id,count:item.batch_count,total_bytes:item.batch_bytes,status:state
      })});
  });
}

// A process can stop between unlink and the SQLite transaction. Reconcile
// existence on startup but never repeat an unlink whose outcome is unknown.
export async function reconcileRemovals(store:Store,root:string) {
  for(const item of store.all<Removal>("SELECT * FROM file_removals WHERE status='pending'")){
    const row=store.get<PhysicalFile>('SELECT * FROM files WHERE id=? AND connection_id=?',item.file_id,item.connection_id);
    const missing=!row||await physicalState(managedPath(root,row))==="missing";
    finish(store,item,'unknown',missing);
  }
}

export async function removeReviewed(app:Application,cid:string,rows:PhysicalFile[],check:Check,states?:Map<string,string>) {
  const batch_id=id(),batch_bytes=rows.reduce((sum,row)=>sum+row.size,0);
  const result:CleanupResult={batch_id,deleted:[],failed:[],remaining:[],bytes:0};
  for(const [index,row] of rows.entries()){
    const target=managedPath(app.files.root,row);
    const actual=await physicalState(target);
    let actor:Member;
    try{actor=check();}catch(error){
      if(!index)throw error;
      result.failed.push({id:row.id,reason:"授权或连接状态已变化，清理已停止。"});
      result.remaining=rows.slice(index+1).map(f=>f.id);
      break;
    }
    const item:Removal={file_id:row.id,connection_id:cid,actor_id:actor.id,size:row.size,
      batch_id,batch_count:rows.length,batch_bytes};
    const stale=states&&states.get(row.id)!==actual;
    if(stale||app.files.usage(row.id)||actual==='invalid'||actual==='unavailable'){
      result.failed.push({id:row.id,reason:stale?"文件已变化，请重新核对。":"文件正在使用或无法安全移除。"});
    }else{
      app.store.run(`INSERT OR REPLACE INTO file_removals(file_id,connection_id,actor_id,size,batch_id,batch_count,batch_bytes,status)
        VALUES (?,?,?,?,?,?,?,'pending')`,item.file_id,cid,actor.id,item.size,batch_id,item.batch_count,batch_bytes);
      let failed=false;
      if(actual!=='missing'){
        try{await fs.unlink(target);}catch{failed=true;}
      }
      finish(app.store,item,failed?"failed":actual==="missing"?"missing":"deleted",!failed);
      if(failed)result.failed.push({id:row.id,reason:"文件删除失败，请检查文件占用及磁盘权限。"});
      else{
        result.deleted.push(row.id);
        if(actual!=='missing')result.bytes+=row.size;
      }
    }
    if(result.failed.length){
      result.remaining=rows.slice(index+1).map(f=>f.id);
      break;
    }
  }
  return result;
}

export async function cleanup(app:Application,cid:string,ids:string[],confirmation:Confirmation|undefined,check:Check){
  return app.files.withConnections([cid],async()=>{
    const {preview,matched,states}=await prepare(app,cid,ids,check);
    if(!preview.rule)throw new AppError(409,"FILE_BUSY",preview.files.find(f=>f.blocked)?.blocked||"请重新核对文件。");
    requireConfirmation(preview.rule,confirmation);
    return removeReviewed(app,cid,matched,check,states);
  });
}

// Bind a connection review to the physical entries too. Replacing a file
// at the same path must invalidate the earlier consent, even at equal size.
export async function removalInventory(app:Application,cid:string){
  const {rows,summary}=fileInventory(app.store,cid);
  const states=new Map<string,string>();
  const hash=createHash('sha256').update(summary.digest);
  for(let i=0;i<rows.length;i+=8){
    const entries=await Promise.all(rows.slice(i,i+8).map(async row=>
      [row.id,await physicalState(managedPath(app.files.root,row))] as const));
    for(const [key,value] of entries){
      states.set(key,value);
      hash.update(JSON.stringify([key,value]));
    }
  }
  return {rows,states,recordDigest:summary.digest,summary:{...summary,digest:hash.digest('hex')}};
}

export function removeConnectionFiles(app:Application,cid:string,check:Check,
  before:(summary:RemovalInventory)=>Promise<void>,remove:()=>void){
  return app.files.withConnections([cid],async()=>{
    check();
    const {rows,summary,recordDigest,states}=await removalInventory(app,cid);
    check();
    for(const row of rows){
      managedPath(app.files.root,row);
      if(app.files.usage(row.id))throw new AppError(409,"FILE_BUSY","仍有文件正在传输，连接尚未移除。");
    }
    // Review the final inventory after waiting for uploads. Do not invalidate
    // the workspace for a stale confirmation.
    await before(summary);
    check();
    if(fileInventory(app.store,cid).summary.digest!==recordDigest)
      throw new AppError(409,"FILE_CHANGED","文件清单已变化，请重新核对。");
    const result=await removeReviewed(app,cid,rows,check,states);
    if(result.failed.length)
      throw new AppError(409,"FILE_DELETE","已清理 "+result.deleted.length+" 个，失败 "+result.failed.length+
        " 个，未处理 "+result.remaining.length+" 个。连接已保留，请检查占用后重新核对。",
        result.deleted.length?"partial":"failed",result);
    check();
    remove();
  });
}
