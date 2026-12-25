import { FileSources, type Provenance } from "./file-sources.js";
import type { Connections } from "./connections.js";
import type { Task } from "./store.js";
import type { FilePurpose } from "../shared/managed-files.js";
import fs from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform, type Readable } from "node:stream";
import { Store, id, now } from "./store.js";
import { AppError } from "./errors.js";
import { KeyedLock } from "./locks.js";

export class Files {
  readonly sources:FileSources;
  private locks = new KeyedLock();
  private transfers=new Map<string,Set<{kind:string}>>();
  activeTransfers() { return this.transfers.keys(); }
  usage(id:string) {
    const active=this.transfers.get(id);
    if(active?.size)return [...active][0].kind==="copy"?"正在复制文件":"正在下载文件";
  }
  private lease(id:string,kind:string){
    const group=this.transfers.get(id)??new Set<{kind:string}>();
    const entry={kind};
    group.add(entry);
    this.transfers.set(id,group);
    return ()=>{
      if(group.delete(entry)&&!group.size)this.transfers.delete(id);
    };
  }
  download(cid:string,id:string,check:()=>void){
    return this.withConnections([cid],async()=>{
      const file=await this.resolve(cid,id);
      check();
      return {file,release:this.lease(id,"download")};
    });
  }
  constructor(
    private store: Store,
    readonly root: string,
    private limit: number,
    connections: Connections,
  ) { this.sources=new FileSources(store,connections); }
  async init() {
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
  }
  withConnections<T>(ids: string[], operation: () => Promise<T>): Promise<T> {
    const keys = [...new Set(ids)].sort();
    const lock = (index: number): Promise<T> => index === keys.length
      ? operation()
      : this.locks.run(keys[index], () => lock(index + 1));
    return lock(0);
  }
  list(cid: string) {
    return this.store.all(
      "SELECT id,name,size,kind,created_at FROM files WHERE connection_id=? ORDER BY created_at DESC",
      cid,
    );
  }
  async resolve(
    cid: string,
    fid: string,
  ): Promise<{
    id: string;
    name: string;
    size: number;
    kind: string;
    path: string;
  }> {
    const row = this.store.get(
      "SELECT * FROM files WHERE id=? AND connection_id=?",
      fid,
      cid,
    );
    if (!row) throw new AppError(404, "FILE_NOT_FOUND", "文件不存在。");
    if(row.relative_path!==row.id || !/^[a-f0-9-]{36}$/.test(row.id))
      throw new AppError(403, "FILE_PATH", "文件路径无效。");
    const target=path.join(this.root,row.id);
    try {
      const stat=await fs.lstat(target);
      if(!stat.isFile()||stat.size!==row.size)throw new Error();
      await fs.access(target,fs.constants.R_OK);
    } catch {
      throw new AppError(409,"FILE_UNAVAILABLE","文件缺失、已变化或不可读取，请重新核对。");
    }
    return {
      id: row.id,
      name: row.name,
      size: row.size,
      kind: row.kind,
      path: target,
    };
  }
  async upload(
    cid: string,
    actor: string,
    name: string,
    source: Readable,
    kind = "upload",
    maximum = this.limit,
    provenance?:Provenance,
  ) {
    // A file stream may fail while waiting for another upload/deletion.
    const onError = () => {};
    source.on("error", onError);
    try {
      return await this.locks.run(cid, async () => {
        if (!this.store.get("SELECT id FROM connections WHERE id=?", cid))
          throw new AppError(404, "CONNECTION_NOT_FOUND", "连接已不存在。");
        return this.write(cid, actor, name, source, kind, maximum, provenance ?? this.sources.upload(cid,actor,kind));
      });
    } catch (error) {
      source.destroy();
      throw error;
    } finally {
      source.off("error", onError);
    }
  }
  private async write(
    cid: string,
    actor: string,
    name: string,
    source: Readable,
    kind: string,
    maximum: number,
    provenance:Provenance,
    recheck?:()=>void,
  ) {
    const fid = id(),
      target = path.join(this.root, fid),
      limit = maximum;
    let size = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        callback(
          size > limit
            ? new AppError(413, "FILE_TOO_LARGE", "文件超过允许的大小。")
            : null,
          chunk,
        );
      },
    });
    try {
      await pipeline(
        source,
        counter,
        createWriteStream(target, { flags: "wx", mode: 0o600 }),
      );
      if ("truncated" in source && source.truncated)
        throw new AppError(
          413,
          "FILE_TOO_LARGE",
          "上传未完成，文件超过允许的大小。",
        );
      const safeName =
        path
          .basename(name.replaceAll("\\", "/"))
          .replace(/[\x00-\x1f\x7f]/g, "")
          .slice(0, 240) || "file";
      recheck?.();
      const created=now();
      this.store.transaction(()=>{
        this.store.run("INSERT INTO files VALUES (?,?,?,?,?,?,?,?)",fid,cid,actor,safeName,fid,size,kind,created);
        this.sources.record(fid,provenance,created);
      });
      return { id: fid, name: safeName, size, kind };
    } catch (error) {
      await fs.rm(target, { force: true });
      throw error;
    }
  }
  async copy(sourceCid: string, fid: string, cid: string, actor: string, recheck?:()=>void) {
    return this.withConnections([sourceCid,cid], async()=>{
      recheck?.();
      const file = await this.resolve(sourceCid, fid);
      recheck?.();
      if(!this.store.get("SELECT id FROM connections WHERE id=?",cid))
        throw new AppError(404,"CONNECTION_NOT_FOUND","连接已不存在。");
      const release=this.lease(fid,"copy");
      try{
        return await this.write(cid,actor,file.name,createReadStream(file.path),"copy",Number.MAX_SAFE_INTEGER,this.sources.copy(sourceCid,fid),recheck);
      } finally {release();}
    });
  }
  async register(task:Task, purpose:FilePurpose, name:string,source:string) {
    return this.upload(task.connection_id,task.actor_id,name,createReadStream(source),"artifact",
      Number.MAX_SAFE_INTEGER,this.sources.artifact(task,purpose));
  }
  async clear() {
    for (const name of await fs.readdir(this.root))
      if (/^[a-f0-9-]{36}$/.test(name))
        await fs.rm(path.join(this.root, name), { force: true });
  }
}
