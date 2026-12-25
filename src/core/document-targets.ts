import { createHash, randomUUID } from "node:crypto";
import type { Document } from "mongodb";
import { AppError, classify } from "./errors.js";
import { KeyedLock } from "./locks.js";
import { runtimeRevision, type ConnectionRow } from "./store.js";

type Target = [database: string, collection?: string];
function namespace(name: unknown): Target[] {
  if (typeof name !== "string") return [];
  const dot = name.indexOf(".");
  return dot > 0 ? [[name.slice(0,dot),name.slice(dot+1)]] : [];
}
function output(database: string, command: Document): Target[] {
  if (!Array.isArray(command.pipeline)) return [];
  const targets: Target[] = [];
  for (const stage of command.pipeline) {
    const value = stage?.$out ?? stage?.$merge?.into ?? stage?.$merge;
    if (typeof value === "string") targets.push([database,value]);
    else if (typeof value?.coll === "string") targets.push([value.db ?? database,value.coll]);
  }
  return targets;
}
function structure(database:string, name:string, command:Document):Target[] {
  switch(name) {
    case "dropDatabase": return [[database]];
    case "renameCollection": return [...namespace(command.renameCollection), ...namespace(command.to)];
    case "create": case "drop": return [[database,command[name]]];
    case "aggregate": return Array.isArray(command.pipeline) && command.pipeline.some((s:Document)=>s?.$out) ? output(database,command) : [];
    default: return [];
  }
}

interface History { epoch: string; sequence: number; changed: Map<string,number> }
/** A tab keeps the sequence from when it opened. Unrelated DDL doesn't invalidate
 * it. A fresh service epoch always makes outstanding revisions fail closed. */
export class DocumentTargets {
  private readonly locks = new KeyedLock();
  private readonly histories = new Map<string,History>();
  private history(cid: string) {
    let current=this.histories.get(cid);
    if (!current) {
      current={epoch:randomUUID(),sequence:0,changed:new Map()};
      this.histories.set(cid,current);
    }
    return current;
  }

  private revision(row:ConnectionRow, database:string, collection:string, previous?:string, outputs:Target[] = []) {
    const state=this.history(row.id);
    const sequence=previous===undefined ? state.sequence : Number(previous.split(".",1)[0]);
    const fingerprint=createHash("sha256").update(JSON.stringify([
      state.epoch,row.id,runtimeRevision(row),database,collection,sequence,
    ])).digest("hex");
    const revision=sequence+"."+fingerprint;
    const stale=([db,coll]:Target) => [JSON.stringify([db]),JSON.stringify([db,coll])]
      .some(key=>(state.changed.get(key) ?? 0)>sequence);
    if (previous!==undefined && (previous!==revision || stale([database,collection]) || outputs.some(stale)))
      throw new AppError(409,"TARGET_CHANGED","数据库或集合已变更。草稿已保留，请核对目标后在新标签中操作。");
    return revision;
  }

  open(row:ConnectionRow, database:string, collection:string, previous?:string) {
    return this.locks.run(row.id,async()=>({revision:this.revision(row,database,collection,previous)}));
  }

  async run<T>(row:ConnectionRow, database:string, name:string, command:Document, revision:string|undefined, execute:()=>Promise<T>) {
    const changed=structure(database,name,command);
    if (revision===undefined && !changed.length) return execute();
    return this.locks.run(row.id,async()=>{
      if (revision!==undefined) {
        const singleRead=name==="find" && command.singleBatch===true;
        if ((!singleRead && !["insert","update","delete","aggregate"].includes(name)) || typeof command[name]!=="string")
          throw new AppError(422,"INVALID_TARGET","请重新核对操作目标。");
        this.revision(row,database,command[name],revision,name==="aggregate"?output(database,command):[]);
      }
      let invalidate=true;
      try { return await execute(); }
      catch (error) {
        invalidate=classify(error,true).outcome!=="failed";
        throw error;
      } finally {
        if (changed.length && invalidate) {
          const history=this.history(row.id);
          const sequence=++history.sequence;
          for (const target of changed) history.changed.set(JSON.stringify(target),sequence);
          // Bound tombstones without ever re-enabling a previously invalidated tab.
          if (history.changed.size>4096) this.histories.delete(row.id);
        }
      }
    });
  }
}
