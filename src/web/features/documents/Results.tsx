import { useMemo, useLayoutEffect, useRef, useState } from 'react';
import { Alert, App, Button, Checkbox, Dropdown, Menu, Popover, Segmented, Select, Space, Spin } from 'antd';
import { AppModal } from '../../shared/ui/overlays';
import { ColumnWidthOutlined, CopyOutlined, DownloadOutlined, EllipsisOutlined, FullscreenExitOutlined, FullscreenOutlined, TableOutlined, ApartmentOutlined, CodeOutlined, CaretRightOutlined, CaretDownOutlined } from '@ant-design/icons';
import { AccessHint } from '../../shared/ui/AccessButton';
import { JsonEditor } from '../../shared/ui/components';
import { errorText } from '../../shared/api/api';
import { fullReadReason } from './completeDocument';
import { canEditDocument } from './documentEdit';
import { branch, cellValue, display, visibleColumns, editableSource, typeOf, type Snapshot } from './resultModel';
import { object, print, type Doc } from '../../../shared/document-query.js';

import { shortcuts, type Shortcut } from './queryAssist';
import { copyText } from '../../shared/ui/clipboard';

export interface Cell { path: string[]; value: unknown; doc: Doc }
type View = '表格' | '树形' | 'JSON';
const views = [
  { label: '表格', value: '表格', icon: <TableOutlined /> },
  { label: '树形', value: '树形', icon: <ApartmentOutlined /> },
  { label: 'JSON', value: 'JSON', icon: <CodeOutlined /> },
];
interface Props {
  identity: React.ReactNode;
  preview?: React.ReactNode;
  empty: (exitFull:()=>void)=>React.ReactNode;
  fullReason?:string;
  onReadFull:(row:Doc)=>Promise<Doc>;
  officialExport?:React.ReactNode;
  matchCount?: React.ReactNode;
  editReason?:string; deleteReason?:string; queryReason?:string;
  visible: boolean; data?: Snapshot; busy: boolean; readOnly: boolean; expired: boolean; stale:boolean;
  size: number; onPage: (offset: number, size: number) => void;
  onEdit: (row: Doc) => void; onDelete: (row: Doc) => void;
  onSort: (key: string, dir: 1 | -1) => void;
  onDetails: () => void;
  onShortcut: (action:Shortcut,cell:Cell) => void;
}

function download(text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url; link.download = 'documents-page.ejson'; link.click();
  URL.revokeObjectURL(url);
}
function Value({ value }: { value: unknown }) {
  const type = typeOf(value), shown = display(value);
  return <span className="dq-value" title={type} data-type={type}>{shown.length > 512 ? shown.slice(0, 512) + '…' : shown}</span>;
}
type Inspect = (cell: Cell) => void;

type Context = (event: React.MouseEvent,cell:Cell) => void;
type Expansion = Map<string,{open:boolean;count:number}>;
function TreeNode({ cell, inspect, index, context, expansion }: { expansion:Expansion; context: Context; cell: Cell; inspect: Inspect; index: number }) {
  const { value, path, doc } = cell;
  const id = JSON.stringify([index,...path]);
  const [state, setState] = useState(() => expansion.get(id) ?? {open:!path.length && index === 0,count:50});
  const {open,count} = state;
  function change(next: typeof state) { expansion.set(id,next); setState(next); }
  const subtree = branch(value), label = path.at(-1) ?? '文档 ' + (index + 1);
  const keys = open && object(value) ? Object.keys(value) : [];
  const length = Array.isArray(value) ? value.length : keys.length;
  return <div className="dq-node">
    <div className="dq-node-line" onContextMenu={event => context(event,cell)}>
      <button type="button" aria-label={label} aria-expanded={subtree ? open : undefined} onClick={() => subtree ? change({open:!open,count}) : inspect(cell)}>
        {subtree ? open ? <CaretDownOutlined /> : <CaretRightOutlined /> : <span className="dq-leaf" />}
        <strong>{label}</strong>
      </button>
      <button type="button" onClick={() => inspect(cell)}><Value value={value} /></button>
      <small>{typeOf(value)}</small>
    </div>
    {subtree && open && <div className="dq-children">
      {Array.from({ length: Math.min(count, length) }, (_, i) => {
        const key = Array.isArray(value) ? String(i) : keys[i];
        const child = Array.isArray(value) ? value[i] : (value as Doc)[key];
        return <TreeNode key={key} cell={{ doc, path: [...path, key], value: child }} index={index} inspect={inspect} context={context} expansion={expansion} />;
      })}
      {length > count && <Button type="link" size="small" onClick={() => change({open,count:count+50})}>继续展开（剩余 {length - count} 项）</Button>}
    </div>}
  </div>;
}

export default function Results({ identity, preview, empty, officialExport, onReadFull, fullReason, matchCount, editReason, deleteReason, queryReason, data, busy, visible, readOnly, expired, stale, size, onPage, onEdit, onDelete, onSort, onDetails, onShortcut }: Props) {
  const { message } = App.useApp();
  const [view, setView] = useState<View>('表格');
  const [full, setFull] = useState(false);
  const [moreTools, setMoreTools] = useState(false);
  const [detail, inspect] = useState<Cell>();
  const [widths, setWidths] = useState(new Map<string, number>());
  const [hidden, setHidden] = useState<string[]>([]);
  const scroll = useRef<HTMLDivElement>(null);
  const [viewport,setViewport] = useState({left:0,width:1600});
  const offset = data?.offset ?? 0;
  const expansion = useMemo<Expansion>(() => new Map(), [offset,data?.query]);
  const positions = useMemo(() => ({ 表格:{left:0,top:0}, 树形:{left:0,top:0}, JSON:{left:0,top:0} }),[offset,data?.query]);
  const rows = useMemo(() => data?.documents.slice(offset - data.first,offset - data.first + size) ?? [], [data,offset,size]);
  const json = useMemo(() => visible && view === 'JSON' ? print(rows) : '', [view,visible,rows]);
  useLayoutEffect(() => {
    if (!visible) { setFull(false); inspect(undefined); return; }
    const container = scroll.current!;
    container.scrollTo(positions[view]);
    const measure = () => setViewport({left:container.scrollLeft,width:container.clientWidth});
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [visible,view,positions]);
  useLayoutEffect(() => {
    if (!full) return;
    const old = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.ant-modal-wrap:not(.ant-modal-hidden), dialog:modal')) setFull(false); };
    document.addEventListener('keydown', close);
    return () => { document.body.style.overflow = old; document.removeEventListener('keydown', close); };
  }, [full]);
  const [menu,setMenu] = useState<{ x:number; y:number; cell:Cell }>();
  const context: Context = (event,cell) => {
    event.preventDefault();
    setMenu({x:Math.min(event.clientX,window.innerWidth-215),y:Math.max(4,Math.min(event.clientY,window.innerHeight-450)),cell});
  };
  useLayoutEffect(() => {
    if (!menu) return;
    if (!visible) { setMenu(undefined); return; }
    const close = (e:Event) => { if (!(e.target as Element)?.closest?.('.dq-context')) setMenu(undefined); };
    const escape = (e:KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setMenu(undefined); } };
    document.addEventListener('pointerdown',close,true);
    document.addEventListener('keydown',escape,true);
    return () => { document.removeEventListener('pointerdown',close,true); document.removeEventListener('keydown',escape,true); };
  }, [menu,visible]);
  const copySequence=useRef(0);
  useLayoutEffect(()=>{
    setMenu(undefined); inspect(undefined);
  },[data?.query,offset]);
  useLayoutEffect(()=>()=>{++copySequence.current;},[data,visible,stale,fullReason,busy]);
  if (!visible) return null;

  const columns = data?.columns ?? [], shown = columns.filter(key => !hidden.includes(key));
  const setWidth = (key: string, w: number) => setWidths(prev => new Map(prev).set(key, Math.max(90, Math.min(900, w))));
  const narrow=viewport.width>0 && viewport.width<540;
  const numberWidth=narrow?40:52, actionWidth=narrow?52:64;
  const width = (key: string) => widths.get(key) ?? (key === '_id' ? (narrow?116:224) : (narrow?132:186));
  const visibleFields = visibleColumns(shown,width,viewport.left,viewport.width);
  const source = data && editableSource(data.query) ? 'query' : 'other';
  const command = data?.query.command;
  const sort = Array.isArray(command?.pipeline) ? command.pipeline.at(-1)?.$sort : command?.sort;
  const total = data?.loaded ?? 0;
  function copy(text: string) {
    ++copySequence.current;
    void copyText(text).then(() => message.success('已复制')).catch(() => message.error('无法写入剪贴板'));
  }
  const completeLabel='读取并复制完整文档';
  const restriction=(doc:Doc)=>fullReadReason(data?.query,doc,stale,fullReason || (busy?'请等待当前操作结束。':undefined));
  async function copyFull(doc:Doc) {
    if (restriction(doc)) return;
    const request=++copySequence.current;
    const close=message.loading('正在读取数据库当前版本…',0);
    try {
      const current=await onReadFull(doc);
      if (request!==copySequence.current) return;
      await copyText(print(current)).catch(()=>{throw new Error('无法写入剪贴板');});
      void message.success('已复制数据库当前版本的完整文档');
    } catch (e) {
      if (request===copySequence.current) void message.error(errorText(e));
    } finally { close(); }
  }
  const fullItem=(doc:Doc)=>({
    key:'complete',disabled:!!restriction(doc),
    label:<AccessHint placement="left" reason={restriction(doc)} label={completeLabel}>{completeLabel}</AccessHint>,
  });
  const actions = (doc: Doc) => {
    const disabled = readOnly || busy || !canEditDocument(source, doc);
    return <Dropdown trigger={['click']} menu={{ items: [
      { key: 'view', label: '查看文档', onClick: () => inspect({ doc, path: [], value: doc }) },
      { key: 'copy', label: '复制当前结果', onClick: () => copy(print(doc)) },
      ...(preview ? [] : [
        { ...fullItem(doc), onClick: () => void copyFull(doc) },
        { key: 'edit', label:<AccessHint placement="left" reason={editReason} label="编辑">编辑</AccessHint>, disabled:disabled||!!editReason, onClick: () => onEdit(doc) },
        { key: 'delete', label:<AccessHint placement="left" reason={deleteReason} label="删除">删除</AccessHint>, danger: true, disabled:disabled||!!deleteReason, onClick: () => onDelete(doc) }]),
    ] }}><Button type="text" size="small" aria-label="文档操作" icon={<EllipsisOutlined />} /></Dropdown>;
  };
  return <section className={'dq-results' + (full ? ' dq-full' : '')} aria-label="查询结果">
    {full && <div className="dq-full-target">{identity}</div>}
    {data && stale && <Alert banner type="warning" message={'上次查询结果 · '+new Date(data.executedAt).toLocaleString()+'。请重新查询后再编辑或删除。'} />}
    {data && <div className="dq-result-bar">
      <Segmented options={views} value={view} onChange={v => setView(v as View)} />
      <div className="dq-result-tools">
        {view === '表格' && !!columns.length && <Popover trigger="click" title="显示字段" content={<div className="dq-columns">
          <Button type="link" size="small" onClick={() => setHidden([])}>显示全部</Button>
          {columns.map(key => <Checkbox key={key} checked={shown.includes(key)} disabled={shown.length === 1 && shown.includes(key)}
            onChange={e => setHidden(e.target.checked ? hidden.filter(k => k !== key) : [...hidden, key])}>{key}</Checkbox>)}
        </div>}><Button size="small" type="text" icon={<ColumnWidthOutlined />} title="显示字段" aria-label="字段"><span className="dq-tool-label">字段</span></Button></Popover>}
        {view === 'JSON' && !!rows.length && <Dropdown trigger={['click']} menu={{items:rows.map((doc,i) => ({key:i,label:'文档 '+(offset+i+1),onClick:() => copy(print(doc))}))}}><Button size="small" type="text">复制当前结果</Button></Dropdown>}
        <Button type="text" size="small" title="复制本页 EJSON" aria-label="复制本页 EJSON" disabled={!rows.length} icon={<CopyOutlined />} onClick={() => copy(print(rows))}><span className="dq-tool-label">复制本页</span></Button>
        {!preview && <Button className="dq-more-tools" type="text" size="small" aria-label="更多结果操作" title="更多结果操作"
          aria-expanded={moreTools} icon={<EllipsisOutlined/>} onClick={()=>setMoreTools(!moreTools)}/>}
        <div className={'dq-secondary-tools'+(moreTools?' is-open':'')}>
        {!preview && <Button type="text" size="small" title="导出本页 EJSON" aria-label="导出本页 EJSON" disabled={!rows.length} icon={<DownloadOutlined />} onClick={() => download(print(rows))}>导出本页</Button>}
        {officialExport}
        {!preview && <Button type="text" size="small" onClick={onDetails}>执行详情</Button>}
        </div>
        <Button type="text" size="small" title={full ? '退出全屏' : '结果全屏'} aria-label={full ? '退出全屏' : '结果全屏'} icon={full ? <FullscreenExitOutlined /> : <FullscreenOutlined />} onClick={() => setFull(!full)} />
      </div>
      {preview ? <div className="dq-result-scope dq-preview">{preview}</div> : <div className="dq-result-scope">
        <span className="dq-result-info">
          <strong title={data.query.database+'.'+data.query.collection}>{data.query.database}.{data.query.collection}</strong>
          <span>本页 {rows.length} 条</span><span>累计已加载 {total.toLocaleString()} 条</span>
          {command && 'find' in command && <span>查询上限 {command.limit ? Number(command.limit).toLocaleString()+' 条':'不限'}</span>}
          <span>首次用时 {data.duration} ms</span>
        </span>
        {matchCount}
      </div>}
    </div>}
    <div className="dq-scroll" ref={scroll} onScroll={e => {
      const left = e.currentTarget.scrollLeft;
      if (view !== 'JSON') positions[view] = {left,top:e.currentTarget.scrollTop};
      if (view === '表格' && Math.abs(left-viewport.left)>150) setViewport({...viewport,left});
    }}>
      {!rows.length ? <div className="dq-empty">{empty(()=>setFull(false)) ?? <Space role="status"><Spin size="small"/>正在执行查询</Space>}</div> :
        view === 'JSON' ? <JsonEditor readOnly compact fill label="本页文档" scrollPosition={positions.JSON} value={json} /> :
        view === '树形' ? rows.map((doc, i) => <div className="dq-tree" key={offset + i}>
          <TreeNode index={offset + i} cell={{ doc, value: doc, path: [] }} inspect={inspect} context={context} expansion={expansion} />
          {actions(doc)}
        </div>) :
        <table className="dq-table" style={{ width: visibleFields.total + numberWidth + actionWidth }}>
          <colgroup><col style={{ width:numberWidth }} />
            {!!visibleFields.before && <col style={{width:visibleFields.before}} />}
            {visibleFields.keys.map(key => <col key={key} style={{width:width(key)}} />)}
            {!!visibleFields.after && <col style={{width:visibleFields.after}} />}
            <col style={{width:actionWidth}} />
          </colgroup>
          <thead><tr><th>#</th>{!!visibleFields.before && <th aria-hidden />}{visibleFields.keys.map(key => {
            const current = object(sort) ? cellValue(sort, key) : undefined;
            return <th key={key} aria-sort={current === 1 ? 'ascending' : current === -1 ? 'descending' : undefined}>
              <AccessHint reason={queryReason} label={key+' · 排序'}><button type="button" title={key + ' · 排序'} disabled={!!preview || !!queryReason || busy || stale || !key || key.includes('.') || key.startsWith('$')}
                onClick={() => onSort(key, current === 1 ? -1 : 1)}>{key}{current === 1 ? ' ↑' : current === -1 ? ' ↓' : ''}</button></AccessHint>
              <span className="dq-resize" role="separator" aria-label={'调整 ' + key + ' 列宽'} aria-orientation="vertical" tabIndex={0}
                onKeyDown={e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') setWidth(key, width(key) + (e.key === 'ArrowRight' ? 20 : -20)); }}
                onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); e.currentTarget.dataset.start = String(width(key) - e.clientX); }}
                onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) setWidth(key, Number(e.currentTarget.dataset.start) + e.clientX); }} />
            </th>;
          })}{!!visibleFields.after && <th aria-hidden />}<th>操作</th></tr></thead>
          <tbody>{rows.map((doc, i) => <tr key={offset + i}><td>{offset + i + 1}</td>
            {!!visibleFields.before && <td aria-hidden />}
            {visibleFields.keys.map(key => {
              const cell = { doc, path: [key], value: cellValue(doc, key) };
              return <td key={key} onContextMenu={e => context(e,cell)}><button type="button" onClick={() => inspect(cell)}><Value value={cell.value} /></button></td>;
            })}
            {!!visibleFields.after && <td aria-hidden />}
            <td>{actions(doc)}</td></tr>)}</tbody>
        </table>}
    </div>
    {data && !preview && <div className="dq-pager">
      <Select aria-label="每页文档数" value={size} options={[10,25,50,100].map(n => ({ value:n, label: n + ' 条 / 页' }))}
        disabled={busy} onChange={n => onPage(Math.max(data.first, Math.floor(offset / n) * n), n)} />
      <span>本页</span><span>{rows.length ? '第 ' + (offset + 1) + '–' + (offset + rows.length) + ' 条' : '0 条'}</span>
      {expired && <span role="status">游标已关闭或过期，继续读取请重新查询</span>}
      <Space>
        <Button disabled={busy || !offset} onClick={() => onPage(Math.max(0, offset - size), size)}>上一页</Button>
        <Button loading={busy} disabled={offset + rows.length >= total && (!data.more || expired || stale || !!queryReason)} onClick={() => onPage(offset + rows.length, size)}>下一页</Button>
      </Space>
    </div>}
    {menu && <Menu className="dq-context" style={{left:menu.x,top:menu.y}} selectable={false}
      items={[
        ...(preview ? [] : Object.entries(shortcuts).map(([key,label]) => ({key,label:<AccessHint placement="right" reason={queryReason} label={label}>{label}</AccessHint>,disabled:!!queryReason || stale || !menu.cell.path.length ||
          (menu.cell.value === undefined && ['eq','ne','gt','lt'].includes(key))}))),
        ...(preview ? [] : [{type:'divider' as const}]),
        {key:'name',label:'复制字段名',disabled:!menu.cell.path.length},
        {key:'path',label:'复制字段路径',disabled:!menu.cell.path.length},
        {key:'value',label:'复制字段值',disabled:menu.cell.value === undefined},
        {key:'doc',label:'复制当前结果'},
        ...(preview ? [] : [fullItem(menu.cell.doc)]),
      ]}
      onClick={({key}) => {
        const {cell} = menu;
        setMenu(undefined);
        if (key === 'name') copy(cell.path.at(-1)!);
        else if (key === 'path') copy(cell.path.join('.'));
        else if (key === 'value') copy(typeof cell.value === 'string' ? cell.value : print(cell.value));
        else if (key === 'doc') copy(print(cell.doc));
        else if (key === 'complete') void copyFull(cell.doc);
        else { setFull(false); onShortcut(key as Shortcut,cell); }
      }}/>}
    <AppModal open={!!detail} width={760} title={detail?.path.join('.') || '文档详情'} onCancel={() => inspect(undefined)}
      footer={<Space wrap>
        {!!detail?.path.length && <Button onClick={() => copy(detail.path.join('.'))}>复制字段路径</Button>}
        <Button disabled={detail?.value === undefined} onClick={() => copy(print(detail?.value))}>复制值</Button>
        <Button onClick={() => copy(print(detail?.doc))}>复制当前结果</Button>
        {detail && <AccessHint label={completeLabel} reason={restriction(detail.doc)}>
          <Button onClick={()=>void copyFull(detail.doc)} disabled={!!restriction(detail.doc)}>{completeLabel}</Button>
        </AccessHint>}
      </Space>} destroyOnClose>
      {detail && <JsonEditor label={typeOf(detail.value)} value={display(detail.value) === '缺失' && detail.value === undefined ? '字段不存在' : print(detail.value)} readOnly height={380} />}
    </AppModal>
  </section>;
}
