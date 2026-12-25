import { Type, type Static } from "@sinclair/typebox";
import type { Application } from "../core/application.js";
import { AppError } from "../core/errors.js";
import type { Store } from "../core/store.js";
import type { Member } from "../shared/contracts.js";
import { visibleFiles, fileJoin, taskReferences } from "../core/file-catalog.js";

const text=Type.Optional(Type.String({maxLength:512}));
export const ListQuery=Type.Object({
  paged:Type.Optional(Type.Boolean()),limit:Type.Optional(Type.Integer({minimum:1,maximum:100})),
  cursor:text,from:Type.Optional(Type.Number()),to:Type.Optional(Type.Number()),
  category:text,search:text,job_id:text,tool:text,state:text,candidates:Type.Optional(Type.Boolean()),
});
type Query=Static<typeof ListQuery>;
type Position=[number,number?,string?];
const encode=(p:Position)=>Buffer.from(JSON.stringify(p)).toString("base64url");
function invalid():never {throw new AppError(400,"LIST_FILTER","请核对时间范围和分页位置。");}

// The seek key orders records with equal timestamps. The rowid ceiling also
// excludes inserts with a timestamp equal to the last row of the first page.
function page(store:Store,cid:string,table:"tasks"|"files",q:Query) {
  if(q.from!==undefined&&q.to!==undefined&&q.to<=q.from)invalid();
  const where=["f.connection_id=?"],values:(string|number)[]=[cid],limit=q.limit??20;
  function filter(clause:string,value?:number|string){
    if(value!==undefined&&value!==""){where.push(clause);values.push(value);}
  }
  filter("f.created_at>=?",q.from);filter("f.created_at<?",q.to);
  let pos:Position;
  if(q.cursor) {
    try {pos=JSON.parse(Buffer.from(q.cursor,"base64url").toString());}catch{invalid();}
    if(!Array.isArray(pos)||!Number.isSafeInteger(pos[0])||pos[0]<0||
      (pos.length!==1&&(pos.length!==3||!Number.isFinite(pos[1])||typeof pos[2]!=="string")))invalid();
  } else pos=[store.get("SELECT coalesce(max(rowid),0) AS last FROM "+table)?.last];
  filter("f.rowid<=?",pos[0]);
  function read(sql:string){
    const args=[...values],clauses=[...where];
    if(pos.length===3){clauses.push("(f.created_at,f.id)<(?,?)");args.push(pos[1]!,pos[2]!);}
    const rows=store.all(sql+" WHERE "+clauses.join(" AND ")+" ORDER BY f.created_at DESC,f.id DESC LIMIT ?",...args,limit+1);
    const more=rows.length>limit;
    if(more)rows.pop();
    const last=rows.at(-1);
    return {rows,meta:{first_cursor:encode([pos[0]]),has_more:more,
      next_cursor:more&&last?encode([pos[0],last.created_at,last.id]):null}};
  }
  function totals(){
    return store.get("SELECT COUNT(*) count,coalesce(sum(f.size),0) bytes "+fileJoin+" WHERE "+where.join(" AND "),...values);
  }
  // File and task references can overlap. Count the union once per matching
  // file, without loading bodies or probing the whole volume on every page.
  function candidates(busy:Set<string>,count:number) {
    const in_use=busy.size?store.get(`WITH busy(id) AS (SELECT value FROM json_each(?))
      SELECT COUNT(*) AS n ${fileJoin} WHERE ${where.join(" AND ")} AND
        (f.id IN busy OR (json_extract(s.snapshot,'$.connection_id')=f.connection_id
          AND json_extract(s.snapshot,'$.job_id') IN busy))`,JSON.stringify([...busy]),...values)!.n:0;
    return {in_use,selectable:count-in_use};
  }
  return {filter,read,totals,candidates};
}

export function jobPage(store:Store,cid:string,q:Query) {
  const p=page(store,cid,"tasks",q);
  p.filter("f.kind=?","tool");p.filter("f.state=?",q.state);
  p.filter("instr(f.id,?)>0",q.job_id);
  const tool="coalesce(json_extract(f.payload,'$.tool'),json_extract(f.payload,'$.spec.tool'))";
  p.filter(tool+"=?",q.tool);
  const {rows,meta}=p.read(`SELECT f.id,f.created_at,f.state,${tool} tool,
    json_extract(f.payload,'$.spec.database') AS database_name,json_extract(f.payload,'$.spec.collection') AS collection_name
    FROM tasks f`);
  return {...meta,jobs:rows};
}

export async function filePage(app:Application,cid:string,member:Member,q:Query,detail?:string) {
  const p=page(app.store,cid,"files",q);
  p.filter("f.id=?",detail);
  if(q.category)p.filter("CASE WHEN f.kind='copy' THEN 'copy' ELSE coalesce(s.purpose,'other') END IN (SELECT value FROM json_each(?))",JSON.stringify(q.category.split(",")));
  // A copied file does not grant access to the original job, even through search.
  const job="json_extract(s.snapshot,'$.job_id')";
  const origin="json_extract(s.snapshot,'$.connection_id')";
  if(q.job_id){
    if(!member.is_admin)p.filter(`EXISTS(SELECT 1 FROM grants g WHERE g.connection_id=${origin} AND g.user_id=? AND g.role='admin')`,member.id);
    p.filter("instr("+job+",?)>0",q.job_id);
  }
  p.filter("instr(lower(f.name||' '||f.id),lower(?))>0",q.search);
  const {rows,meta}=p.read("SELECT f.id,f.created_at "+fileJoin);
  const filtered=detail?undefined:p.totals();
  const totals=detail?{}:{
    total:app.store.get("SELECT count(*) count,coalesce(sum(size),0) bytes FROM files WHERE connection_id=?",cid),
    filtered,can_delete:member.is_admin,
    candidates:q.candidates&&member.is_admin&&filtered
      ?p.candidates(new Set([...taskReferences(app.store,cid).keys(),...app.files.activeTransfers()]),filtered.count)
      :undefined,
  };
  const files=await visibleFiles(app,cid,member,rows.map(row=>row.id));
  return {...meta,...totals,files};
}
