import { useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, Dropdown } from 'antd';
import { useAppConfirm } from '../../shared/ui/overlays';
import { CloseOutlined, EllipsisOutlined, PlusOutlined } from '@ant-design/icons';
import { sameTarget, type Query, type QueryMode, type Target } from '../../../shared/document-query';
import { usePageActive, usePageLeave } from '../../shared/workspace/activity';
import { DraftScopeContext, DraftStoreContext, useDraftState } from '../../shared/workspace/draftState';
import { PendingOwnerContext } from '../../shared/workspace/pendingEdits';
import type { Workspace } from '../../shared/types';
import { WorkbenchPreferenceProvider } from './WorkbenchPreferences';
import type { FilterDraft } from './filterDraft';
import { DocumentPanel } from './DocumentPanel';

import { reusableTab, markObsolete, type Tab, type Tabs } from './targetTabs';
export interface InputState { form: FilterDraft; native: string; pipeline: string; mode: QueryMode }
export interface OpenOptions { query?: Query; inputs?: InputState; execute?: 'run' | 'explain' }
export interface TabActions {
  open: (target: Target, options?: OpenOptions) => void;
  activate: () => void;
  retarget: (target: Target) => void;
  controls: (inputs: InputState) => ReactNode;
  seed?: OpenOptions;
  fields: Map<string,string[]>;
  typeHints: Map<string,Map<string,Set<string>>>;
  onObsolete:()=>void;
  selection?:object;
}
let serial = 0;
function makeTab({ database, collection }: Target): Tab { return { id:'q' + ++serial, database, collection }; }
function initial(target: Target) {
  const tab = makeTab(target);
  return { list:[tab], selected:tab.id };
}

export default function Documents(workspace: Workspace) {
  const { database, collection, connection } = workspace;
  const active = usePageActive();
  const confirmDialog = useAppConfirm();
  const store = useContext(DraftStoreContext), scope = useContext(DraftScopeContext);
  const tabScope = (id: string) => scope + '\u001f' + id;
  const [saved, setTabs] = useDraftState<Tabs | null>('tabs', null, { dirty:false });
  const first = useRef<Tabs>();
  const tabs = saved ?? (first.current ??= initial(workspace));
  const current = tabs.list.find(item => item.id === tabs.selected)!;
  const [previewTab, setPreviewTab] = useState(!saved && workspace.explicitSelection ? current.id : undefined);
  usePageLeave(() => setPreviewTab(undefined));
  // Old reads can only append hints to the maps from their own authorization epoch.
  const typeHints=useMemo(()=>new Map<string,Map<string,Set<string>>>(),[workspace.accessEpoch]);
  const fields=useMemo(()=>new Map<string,string[]>(),[workspace.accessEpoch]);
  const seeds = useRef(new Map<string, OpenOptions>());
  const previous = useRef<Target>();
  const selection=workspace.intent?.page==='documents'&&sameTarget(workspace.intent,workspace)?workspace.intent:undefined;
  const consumed=useRef<Workspace['intent']>();
  const bar = useRef<HTMLDivElement>(null);
  function sync(tab: Target) {
    previous.current = {database:tab.database, collection:tab.collection};
    if(!sameTarget(tab,workspace))workspace.selectTarget(tab);
  }
  function activate(tab: Tab) {
    setPreviewTab(undefined);
    if (current.id !== tab.id) setTabs({ ...tabs, selected:tab.id });
    sync(tab);
  }
  function open(target: Target, options?: OpenOptions, fromSelection = false) {
    const tab = makeTab(target);
    if(sameTarget(target,workspace))tab.kind=workspace.collectionType;
    setPreviewTab(fromSelection ? tab.id : undefined);
    if (options) seeds.current.set(tab.id, options);
    setTabs({ list:[...tabs.list, tab], selected:tab.id });
    sync(tab);
  }
  function retarget(tab: Tab, target: Target) {
    const next = { id:tab.id, database:target.database, collection:target.collection };
    setTabs({ ...tabs, list:tabs.list.map(t => t.id === tab.id ? next : t) });
    sync(next);
  }
  useLayoutEffect(() => {
    if (!active) return;
    if (!saved) setTabs(tabs);
    const request=selection!==consumed.current?selection:undefined;
    consumed.current=selection;
    if(request?.newQuery && saved){open(workspace);return;}
    if (!request && previous.current && sameTarget(previous.current, workspace)) return;
    if (!previous.current && saved && !collection) { sync(current); return; }
    previous.current = { database, collection };
    const found=reusableTab(tabs,workspace);
    if (found===current) return;
    if (found) activate(found);
    else if (!current.collection && !store?.hasDirty(tabScope(current.id) + '\u001f')) {
      setPreviewTab(workspace.explicitSelection ? current.id : undefined);
      retarget(current, workspace);
    } else open(workspace, undefined, workspace.explicitSelection);
  }, [active, database, collection, selection]);
  useLayoutEffect(()=>{
    const kind=workspace.collectionType;
    if(!active||!kind||kind==='unknown'||current.kind===kind||current.obsolete||!sameTarget(current,workspace))return;
    setTabs(old=>old&&({...old,list:old.list.map(tab=>tab.id===current.id&&sameTarget(tab,current)?{...tab,kind}:tab)}));
  },[active,current.id,workspace.collectionType,database,collection]);
  useLayoutEffect(() => {
    if (!active) return;
    const strip = bar.current;
    const item = strip?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (strip && item) {
      const right = item.offsetLeft + item.offsetWidth - strip.clientWidth;
      strip.scrollLeft = Math.min(item.offsetLeft, Math.max(strip.scrollLeft, right));
    }
    seeds.current.delete(current.id);
  }, [active, current.id]);

  function close(closed: Tab[]) {
    const keep = tabs.list.filter(t => !closed.includes(t));
    const finish = () => {
      const next = keep.includes(current) ? current : keep[Math.max(0, tabs.list.indexOf(current) - 1)] ?? makeTab(current);
      setTabs({ list:keep.length ? keep : [next], selected:next.id });
      for (const t of closed) { store?.removeScope(tabScope(t.id)); seeds.current.delete(t.id); }
      sync(next);
    };
    if (closed.some(t => store?.hasDirty(tabScope(t.id) + '\u001f') || store?.pending().some(p => p.id.startsWith(tabScope(t.id) + '\u001f')))) {
      confirmDialog({ title:'关闭查询标签？', content:'这些标签中的查询条件和未提交的编辑将一并清除。', okText:'关闭标签', cancelText:'取消', okButtonProps:{danger:true}, onOk:finish });
    } else finish();
  }
  function controls(inputs: InputState) {
    return <div className="dq-strip">
      <div className="dq-tablist" role="tablist" aria-label="打开的查询" ref={bar}>
        {tabs.list.map(tab => {
          const title = tab.database + '.' + (tab.collection || '选择集合');
          return <div key={tab.id} className="dq-tab">
            <button role="tab" aria-selected={tab.id === current.id} title={title} onClick={() => activate(tab)}>{title}{tab.obsolete?' · 目标已变更':''}</button>
            <button aria-label={'关闭 ' + title} onClick={() => close([tab])}><CloseOutlined /></button>
          </div>;
        })}
      </div>
      <Button title="新建查询" aria-label="新建查询" size="small" type="text" icon={<PlusOutlined />} onClick={() => open(current)} />
      <Dropdown trigger={['click']} menu={{ items:[
        {key:'duplicate',label:'复制标签',onClick:() => open(current, { inputs })},
        {key:'others',label:'关闭其他标签',disabled:tabs.list.length === 1,onClick:() => close(tabs.list.filter(tab => tab !== current))},
      ] }}><Button type="text" aria-label="查询标签操作" size="small" icon={<EllipsisOutlined />} /></Dropdown>
    </div>;
  }
  return <WorkbenchPreferenceProvider key={connection.source_id} connection={connection}>{tabs.list.map(tab => <DraftScopeContext.Provider key={tab.id} value={tabScope(tab.id)}>
    <PendingOwnerContext.Provider value={{connectionId:connection.id, connectionName:connection.name, database:tab.database, collection:tab.collection}}>
      <DocumentPanel {...tab} onResources={workspace.openResources} collectionType={tab.kind==='view'?'view':sameTarget(tab,workspace)?workspace.collectionType:undefined}
        selection={current.id===tab.id?selection:undefined}
        onObsolete={()=>setTabs(old=>markObsolete(old,tab))}
        previewRequested={previewTab===tab.id && sameTarget(tab,workspace)} onJobs={()=>workspace.navigate('tools')} onIndexes={()=>workspace.navigate('indexes')} fields={fields} typeHints={typeHints} selected={current.id === tab.id} connection={connection} seed={seeds.current.get(tab.id)}
        activate={() => activate(tab)} retarget={target => retarget(tab, target)} open={open} controls={controls} />
    </PendingOwnerContext.Provider>
  </DraftScopeContext.Provider>)}</WorkbenchPreferenceProvider>;
}
