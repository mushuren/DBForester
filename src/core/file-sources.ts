import type { FileOrigin, FilePurpose } from "../shared/managed-files.js";
import type { Connections } from "./connections.js";
import type { ConnectionRow, Store, Task } from "./store.js";

export interface Provenance {
  origin?: FileOrigin;
  purpose: FilePurpose;
  generated_at?: number;
  parent_id?: string;
  parent_connection_id?: string;
}

// Match historical artifacts by ID only. A current connection or a repeated
// filename is not evidence of the database that produced a legacy file.
export function migrateFileSources(store:Store) {
  store.db.exec(`
    CREATE TABLE IF NOT EXISTS file_removals(
      file_id TEXT PRIMARY KEY,connection_id TEXT NOT NULL,actor_id TEXT NOT NULL,size INTEGER NOT NULL,
      batch_id TEXT NOT NULL,batch_count INTEGER NOT NULL,batch_bytes INTEGER NOT NULL,status TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS removals_status ON file_removals(status,connection_id);
    CREATE TABLE IF NOT EXISTS task_sources(
      job_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE, snapshot TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS file_sources(
      file_id TEXT PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
      purpose TEXT NOT NULL, generated_at REAL, snapshot TEXT, parent_id TEXT, parent_connection_id TEXT);
    CREATE INDEX IF NOT EXISTS files_by_connection ON files(connection_id,created_at,id);
    CREATE INDEX IF NOT EXISTS files_by_job ON file_sources(json_extract(snapshot,'$.job_id'));
    CREATE INDEX IF NOT EXISTS tasks_by_connection ON tasks(connection_id,kind,created_at,id);
  `);
  if(store.state("file_origins_migrated")) return;
  store.db.exec(`
    INSERT OR IGNORE INTO file_sources(file_id,purpose,generated_at,snapshot)
    SELECT f.id, 'other', f.created_at, json_object(
      'connection_id',t.connection_id,'job_id',t.id,'actor_id',t.actor_id,
      'tool',json_extract(t.payload,'$.spec.tool'),'database',json_extract(t.payload,'$.spec.database'),
      'collection',json_extract(t.payload,'$.spec.collection'))
    FROM tasks t, json_each(CASE WHEN json_valid(t.payload) THEN t.payload ELSE '{}' END,'$.artifacts') a
    JOIN files f ON f.id=CASE WHEN a.type='text' THEN a.value
        WHEN a.type='object' THEN coalesce(json_extract(a.value,'$.id'),json_extract(a.value,'$.file_id')) END
      AND f.connection_id=t.connection_id
    WHERE t.kind='tool' AND f.kind='artifact'
    GROUP BY f.id HAVING COUNT(DISTINCT t.id)=1;
    INSERT OR IGNORE INTO file_sources(file_id,purpose,generated_at)
    SELECT id,CASE WHEN kind='upload' THEN 'upload' ELSE 'other' END,
      CASE WHEN kind<>'copy' THEN created_at END FROM files;
  `);
  store.setState("file_origins_migrated",true);
}

export class FileSources {
  constructor(private store: Store, private connections: Connections) {}

  private snapshot(row: ConnectionRow, actor_id:string): FileOrigin {
    const origin:FileOrigin={connection_id:row.id,actor_id};
    try {
      const {name,environment,target_address,source_id}=this.connections.present(row,"admin");
      return {...origin,name,environment,target_address,source_id};
    } catch {
      // Files remain manageable even if an old connection can no longer be decoded.
      return origin;
    }
  }
  capture(task:Task, connection:ConnectionRow) {
    const source:FileOrigin={...this.snapshot(connection,task.actor_id),job_id:task.id,tool:task.spec.tool,
      database:task.spec.database,collection:task.spec.collection};
    this.store.run('INSERT INTO task_sources(job_id,snapshot) VALUES (?,?)',task.id,JSON.stringify(source));
  }
  upload(cid:string,actor:string,kind:string):Provenance {
    const row=this.store.get<ConnectionRow>('SELECT * FROM connections WHERE id=?',cid);
    return kind==="upload"&&row ? {origin:this.snapshot(row,actor),purpose:"upload"} : {purpose:"other"};
  }
  artifact(task:Task,purpose:FilePurpose):Provenance {
    const record=this.store.get('SELECT snapshot FROM task_sources WHERE job_id=?',task.id);
    const origin:FileOrigin=record?JSON.parse(record.snapshot):{connection_id:task.connection_id,job_id:task.id};
    if ((purpose==="manifest"||purpose==="backup") && task.recovery?.kind==="sharded") origin.paired=true;
    return {origin,purpose};
  }
  copy(cid:string,id:string):Provenance {
    const row=this.store.get('SELECT * FROM file_sources WHERE file_id=?',id);
    return {purpose:row?.purpose??"other",origin:row?.snapshot?JSON.parse(row.snapshot):undefined,
      generated_at:row?.generated_at,parent_id:id,parent_connection_id:cid};
  }
  record(id:string, source:Provenance, created:number) {
    this.store.run(`INSERT INTO file_sources(file_id,purpose,generated_at,snapshot,parent_id,parent_connection_id)
      VALUES (?,?,?,?,?,?)`,id,source.purpose,source.parent_id?source.generated_at??null:created,
      source.origin?JSON.stringify(source.origin):null,source.parent_id??null,source.parent_connection_id??null);
  }
}
