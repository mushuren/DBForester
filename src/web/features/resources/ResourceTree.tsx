import { App, Button, Dropdown, Input, Popover, Select, Tooltip } from 'antd';
import { ClockCircleOutlined, DatabaseOutlined, DownOutlined, EllipsisOutlined, EyeOutlined, KeyOutlined,
  ReloadOutlined, RightOutlined, SearchOutlined, TableOutlined, UnorderedListOutlined } from '@ant-design/icons';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { Connection, Database } from '../../shared/types';
import { connectionPath } from '../../shared/api/api';
import { reads } from '../../shared/api/queries';
import { collectionPath, metadataScope, type CollectionListing } from '../../shared/api/resourceMetadata';
import { invalidateIndexes } from '../../shared/api/indexListings';
import { copyText } from '../../shared/ui/clipboard';
import { CollectionsLoader, IndexLoader, ViewDefinition } from './ResourceLoaders';
import { resourceKey, resourceRows, rowHeight, toggleBranch, visibleWindow,
  type Branch, type ResourceIntent, type ResourceNode } from './treeModel';
import './resources.css';

export interface ResourceSession { keys:Set<string>; scroll:number }
interface Props {
  connection:Connection; database:string; collection:string; databases:Database[];
  loading:boolean; error:string; session:ResourceSession;
  open:(intent:ResourceIntent)=>void;
}

function icon(node:ResourceNode) {
  if(node.type==='database')return <DatabaseOutlined/>;
  if(node.type==='index')return <KeyOutlined/>;
  if(node.type==='indexes')return <UnorderedListOutlined/>;
  if(node.kind==='view')return <EyeOutlined/>;
  if(node.kind==='timeseries')return <ClockCircleOutlined/>;
  return <TableOutlined/>;
}
const kinds:Record<string,string>={view:'视图',collection:'集合',timeseries:'时间序列集合'};

export default function ResourceTree({connection,database,collection,databases,loading,error,session,open}:Props) {
  const {message}=App.useApp();
  const scope=metadataScope(connection);
  const [keys,setKeys]=useState(session.keys);
  const [branches,publishAll]=useState(new Map<string,Branch>());
  const publish=useCallback((key:string,value?:Branch)=>publishAll(previous=>{
    const next=new Map(previous);
    if(value)next.set(key,value);else next.delete(key);
    return next;
  }),[]);
  const [search,setSearch]=useState('');
  const [scopeOpen,setScopeOpen]=useState(false);
  const [chosen,setChosen]=useState<string>();
  const [remote,setRemote]=useState<{db:string;text:string}>();
  const [view,setView]=useState<ResourceNode>();
  const [menu,setMenu]=useState<string>();
  const [cursor,setCursor]=useState(0);
  const [height,setHeight]=useState(360);
  const [top,setTop]=useState(session.scroll);
  const list=useRef<HTMLDivElement>(null);
  const restore=useRef(session.scroll);
  const [locate,setLocate]=useState(false);
  const options=useMemo(()=>databases.map(({name})=>({value:name,label:name})),[databases]);
  const dbs=useMemo(()=>remote?databases.filter(d=>d.name===remote.db):databases,[databases,remote]);
  // Filtering must never create a new subscription or dispose a partially loaded index cursor.
  const expanded=useMemo(()=>resourceRows(dbs,keys,branches,'',()=>undefined),[dbs,keys,branches]);
  const rows=useMemo(()=>remote||!search?expanded:resourceRows(dbs,keys,branches,search,
    db=>reads.peek<CollectionListing>(scope,collectionPath(connection.id,db))?.collections),
    [expanded,dbs,keys,branches,search,remote,scope,connection.id]);
  const windowed=visibleWindow(rows.length,height,top);
  const selected=resourceKey(database,collection);
  const position=Math.min(cursor,rows.length-1);

  useLayoutEffect(()=>{
    const el=list.current!;
    const measure=()=>setHeight(el.clientHeight);
    const observer=new ResizeObserver(measure);
    observer.observe(el);measure();
    return ()=>observer.disconnect();
  },[]);
  useLayoutEffect(()=>{session.keys=keys;},[keys,session]);
  useLayoutEffect(()=>{
    const el=list.current!;
    if(restore.current>0 && el.scrollHeight>el.clientHeight){
      el.scrollTop=restore.current;
      if(el.scrollTop>=restore.current-1)restore.current=0;
    }
    if(locate){
      const index=rows.findIndex(item=>item.key===selected);
      if(index!==-1){focusRow(index);setLocate(false);}
      else if(branches.has(resourceKey(database))&&!branches.get(resourceKey(database))?.busy){
        setLocate(false);message.info('当前集合未在已加载的列表中找到，可按库查找。');
      }
    }
  },[rows,locate,selected]);
  useEffect(()=>{setMenu(undefined);},[search,remote]);
  function resetScroll(){
    restore.current=0;setCursor(0);setTop(0);list.current!.scrollTop=0;session.scroll=0;
  }
  function focusRow(i:number){
    const el=list.current!;
    const next=Math.max(0,Math.min(rows.length-1,i));
    const offset=next*rowHeight;
    if(offset<el.scrollTop)el.scrollTop=offset;
    else if(offset+rowHeight>el.scrollTop+height)el.scrollTop=offset+rowHeight-height;
    setCursor(next);el.focus({preventScroll:true});
  }
  function find(){
    if(!chosen||!search||!databases.some(item=>item.name===chosen))return;
    setKeys(old=>new Set(old).add(resourceKey(chosen)));
    setRemote({db:chosen,text:search});setScopeOpen(false);resetScroll();
  }
  function toggle(node:ResourceNode){
    if(node.open!==undefined)setKeys(old=>{
      if(node.type==='collection'&&!old.has(resourceKey(node.database)))
        return new Set(old).add(resourceKey(node.database)).add(node.key);
      return toggleBranch(old,node.key);
    });
  }
  function refresh(node?:ResourceNode){
    const base=connectionPath(connection.id)+'/databases';
    if(!node||node.type==='database'||node.type==='collection'){
      const target=node?base+'/'+encodeURIComponent(node.database)+'/collections':base;
      reads.invalidate((path,s)=>s===scope&&(path===target||path.startsWith(target+'/')||path.startsWith(target+'?')),true);
    }
    invalidateIndexes(connection.id,node?.database,node?.collection);
  }
  function navigate(node:ResourceNode,page:ResourceIntent['page'],newQuery=false){
    open({database:node.database,collection:node.collection??'',kind:node.kind,page,newQuery,
      index:node.type==='index'?node.name:undefined});
  }
  function activate(node:ResourceNode){
    if(node.type==='collection')navigate(node,'documents');
    else if(node.type==='index')navigate(node,'indexes');
    else if(node.type==='notice')node.action?.();
    else toggle(node);
  }
  function keydown(event:KeyboardEvent){
    const current=rows[position];
    if(!current||menu)return;
    switch(event.key){
      case 'ArrowDown':focusRow(position+1);break;
      case 'ArrowUp':focusRow(position-1);break;
      case 'Home':focusRow(0);break;
      case 'End':focusRow(rows.length-1);break;
      case 'ArrowLeft':
        if(current.open)toggle(current);
        else if(current.parent)focusRow(rows.findIndex(r=>r.key===current.parent));
        break;
      case 'ArrowRight':
        if(current.open===false)toggle(current);
        else if(current.open&&rows[position+1]?.parent===current.key)focusRow(position+1);
        break;
      case 'Enter':case ' ':activate(current);break;
      case 'F10':if(!event.shiftKey)return;
        // fall through
      case 'ContextMenu':if(current.type!=='notice')setMenu(current.key);break;
      default:return;
    }
    event.preventDefault();
  }
  function item(node:ResourceNode,i:number) {
    const {type,key,name,kind}=node;
    const label=type==='collection'?(kinds[kind??'']??'资源')+' '+name:name;
    const actions=[
      ...(type==='collection'?[{key:'open',label:'打开文档工作台',onClick:()=>navigate(node,'documents')},
        {key:'new',label:'在新查询标签中打开',onClick:()=>navigate(node,'documents',true)}]:[]),
      ...(type==='database'||type==='collection'?[{key:'manage',label:'集合管理',onClick:()=>navigate(node,'databases')}]:[]),
      ...(kind==='view'?[{key:'view',label:'查看视图定义',onClick:()=>setView(node)}]:
        type==='database'?[]:[{key:'index',label:'查看索引',onClick:()=>navigate(node,'indexes')}]),
      ...(type==='indexes'?[]:[{key:'copy',label:'复制资源名称',onClick:()=>void copyText(name).then(()=>message.success('已复制资源名称'),()=>message.error('复制失败'))}]),
      {key:'refresh',label:'刷新',onClick:()=>refresh(node)},
    ];
    return <div key={key} id={'resource-node-'+i} className={'resource-node '+type+(position===i?' focused':'')}
      data-resource-kind={kind} title={label} role="treeitem" aria-label={label}
      aria-selected={key===selected} aria-expanded={node.open} aria-level={node.level}
      style={{top:i*rowHeight,paddingLeft:4+(node.level-1)*14}}
      onContextMenu={e=>{if(type!=='notice'){e.preventDefault();focusRow(i);setMenu(key);}}}>
      {type==='notice'?<button type="button" tabIndex={-1} disabled={!node.action} onClick={node.action}>{name}</button>:<>
        {node.open!==undefined?<button type="button" tabIndex={-1} className="node-toggle" aria-label={(node.open?'收起':'展开')+name}
          onClick={()=>{focusRow(i);toggle(node);}}>{node.open?<DownOutlined/>:<RightOutlined/>}</button>:<span className="node-toggle"/>}
        <button type="button" tabIndex={-1} className="node-label" onClick={()=>{focusRow(i);activate(node);}}>
          {icon(node)}<span>{name}</span>{kind==='view'&&<small>视图</small>}
        </button>
        <Dropdown menu={{items:actions,onClick:()=>setMenu(undefined)}} trigger={['click']} placement="bottomRight"
          open={menu===key} onOpenChange={visible=>setMenu(visible?key:undefined)}>
          <button type="button" aria-label={name+' 更多操作'} tabIndex={-1} className="node-more"><EllipsisOutlined/></button>
        </Dropdown>
      </>}
    </div>;
  }
  return <div className="resource-tree">
    <div className="resource-search">
      <Input allowClear prefix={<SearchOutlined/>} placeholder="搜索已加载资源" aria-label="搜索已加载资源" value={search} maxLength={255}
        onChange={e=>{setRemote(undefined);setSearch(e.target.value);resetScroll();}}/>
      <Popover placement="rightTop" trigger="click" open={scopeOpen} onOpenChange={value=>{setScopeOpen(value);if(value)setChosen(database);}}
        title="在指定数据库中查找" content={<div className="tree-search-options">
          <Select showSearch aria-label="选择查找数据库" placeholder="选择数据库" value={chosen} onChange={setChosen} options={options}/>
          <Input value={search} maxLength={255} placeholder="集合或视图名称" aria-label="要查找的集合或视图" onPressEnter={find}
            onChange={e=>{setRemote(undefined);setSearch(e.target.value);}}/>
          <Button type="primary" disabled={!chosen||!search||!databases.some(item=>item.name===chosen)} onClick={find}>查找</Button>
        </div>}>
        <button type="button" className="tree-link">按库查找</button>
      </Popover>
    </div>
    {remote&&<button type="button" className="tree-link tree-filter" onClick={()=>{setRemote(undefined);setSearch('');resetScroll();}}>仅在 {remote.db} 中查找 ×</button>}
    {dbs.filter(item=>keys.has(resourceKey(item.name))).map(({name})=>
      <CollectionsLoader key={resourceKey(name,remote?.text??'')} connection={connection} database={name} search={remote?.text} publish={publish}/>)}
    {expanded.filter(node=>node.type==='indexes'&&node.open).map(node=>
      <IndexLoader key={node.key} connection={connection} database={node.database} collection={node.collection!} kind={node.kind} publish={publish}/>)}
    <div ref={list} role="tree" aria-label="数据库资源" className="resource-list" tabIndex={0}
      aria-activedescendant={position>=windowed.start&&position<windowed.end?'resource-node-'+position:undefined}
      onKeyDown={keydown} onScroll={e=>{const offset=e.currentTarget.scrollTop;setTop(offset);session.scroll=offset;setMenu(undefined);}}>
      {!rows.length?<div className="tree-note">{error||(loading?'正在加载数据库…':search?'未找到匹配的资源':'暂无可见数据库')}</div>:
        <div style={{height:rows.length*rowHeight,position:'relative'}}>
          {rows.slice(windowed.start,windowed.end).map((node,index)=>item(node,index+windowed.start))}
        </div>}
    </div>
    <div className="tree-footer">
      <button type="button" aria-label="刷新资源" onClick={()=>refresh()}><ReloadOutlined/> 刷新资源</button>
      {collection&&<Tooltip title={database+'.'+collection}><button type="button" onClick={()=>{
        setRemote(undefined);setSearch('');resetScroll();setKeys(old=>new Set(old).add(resourceKey(database)));setLocate(true);
      }}>定位当前</button></Tooltip>}
      <button type="button" onClick={()=>{setKeys(new Set());setRemote(undefined);setSearch('');resetScroll();}}>全部收起</button>
    </div>
    {view&&<ViewDefinition connection={connection} node={view} close={()=>setView(undefined)}/>}
  </div>;
}
