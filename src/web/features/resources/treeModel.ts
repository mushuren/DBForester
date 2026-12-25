import type { Collection, Database } from '../../shared/types';

export type Destination='documents'|'indexes'|'databases';
export type ResourceIntent={database:string;collection:string;page:Destination;kind?:string;index?:string;newQuery?:boolean};
export interface Branch {
  items:Collection[];
  busy?:boolean;
  message?:string;
  action?:()=>void;
}
export type NodeType='database'|'collection'|'indexes'|'index'|'notice';
export interface ResourceNode {
  key:string;
  parent?:string;
  level:number;
  type:NodeType;
  database:string;
  collection?:string;
  kind?:string;
  name:string;
  open?:boolean;
  action?:()=>void;
}

export const resourceKey=(...parts:string[])=>JSON.stringify(parts);
export function toggleBranch(previous:Set<string>,key:string) {
  const changed=new Set(previous);
  if(!changed.delete(key))changed.add(key);
  return changed;
}

export function resourceRows(databases:Database[],keys:Set<string>,branches:Map<string,Branch>,
  search:string,loaded:(database:string)=>Collection[]|undefined) {
  const text=search.toLowerCase();
  const rows:ResourceNode[]=[];
  function appendNotice(parent:ResourceNode,branch?:Branch){
    const name=!branch||branch.busy?'正在加载…':branch.message??(!branch.items.length?'暂无可见资源':'');
    if(name)rows.push({...parent,key:'notice'+parent.key,parent:parent.key,level:parent.level+1,
      type:'notice',name,open:undefined,action:branch?.action});
  }
  for(const {name:database} of databases){
    const dbKey=resourceKey(database);
    const branch=branches.get(dbKey);
    const match=!text||database.toLowerCase().includes(text);
    const source=branch?.items??(text?loaded(database):undefined);
    const items=match?source:source?.filter(item=>{
      if(item.name.toLowerCase().includes(text))return true;
      const indexKey=resourceKey(database,item.name,'indexes');
      return keys.has(indexKey)&&branches.get(indexKey)?.items.some(index=>index.name.toLowerCase().includes(text));
    });
    if(!match&&!items?.length)continue;
    const db:ResourceNode={key:dbKey,database,type:'database',name:database,level:1,
      open:keys.has(dbKey)||!!(text&&items?.length)};
    rows.push(db);
    if(!db.open)continue;
    for(const {name:collection,type:kind} of items??[]){
      const key=resourceKey(database,collection);
      const node={key,level:2,database,collection,kind,parent:dbKey};
      const expandable=kind==='collection'||kind==='timeseries';
      const expanded=keys.has(dbKey)&&keys.has(key);
      rows.push({...node,type:'collection',name:collection,open:expandable?expanded:undefined});
      if(!expandable||!expanded)continue;
      const groupKey=resourceKey(database,collection,'indexes');
      const group:ResourceNode={...node,type:'indexes',key:groupKey,level:3,parent:key,name:'索引',open:keys.has(groupKey)};
      rows.push(group);
      if(!group.open)continue;
      const indexes=branches.get(groupKey);
      const matchCollection=match||collection.toLowerCase().includes(text);
      for(const {name} of indexes?.items??[]){
        if(!matchCollection&&!name.toLowerCase().includes(text))continue;
        rows.push({...node,type:'index',name,key:resourceKey(database,collection,'indexes',name),parent:groupKey,level:4});
      }
      appendNotice(group,indexes);
    }
    if(keys.has(dbKey))appendNotice(db,branch);
  }
  return rows;
}

export const rowHeight=32;
export function visibleWindow(size:number,height:number,top:number) {
  const offset=Math.min(Math.max(0,size*rowHeight-height),top);
  return {start:Math.max(0,Math.floor(offset/rowHeight)-5),end:Math.min(size,Math.ceil((offset+height)/rowHeight)+5)};
}
