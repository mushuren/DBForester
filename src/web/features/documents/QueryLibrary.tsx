import { FailureAlert } from '../../shared/ui/FailureAlert';
import { useFailure } from '../../shared/workspace/useFailure';
import { useEffect, useRef, useState } from 'react';
import { Alert, App, Button, Empty, Input, Pagination, Popconfirm, Segmented, Select, Space, Spin, Tag } from 'antd';
import { AppModal, SideDrawer } from '../../shared/ui/overlays';
import { HistoryOutlined, StarOutlined } from '@ant-design/icons';
import { checkValues, isWrite, nativeText, print, type Query } from '../../../shared/document-query';
import { api, connectionPath, errorText, pathPart, post } from '../../shared/api/api';
import { JsonSnippet } from '../../shared/ui/JsonPreview';

import type { Connection, ConnectionList } from '../../shared/types';
import { ConnectionTarget, EnvironmentTag } from '../../shared/ui/ConnectionTarget';
import { groupBySource, originOf, restoreConditions, type Entry } from './querySources';

type Kind = 'history' | 'favorites';
interface Props { connection:Connection; current:()=>Query; onOpen:(query:Query)=>void }
const modes = { query:'条件查询', native:'原生查询', aggregate:'聚合管道' };
const endpoint = (id:string, kind:Kind) => connectionPath(id) + '/query-' + kind;
function savable(query: Query) {
  if (isWrite(query)) throw new Error('写入聚合无法收藏');
  checkValues(query.command,true);
  return query;
}
function scoped(path:string,connection:Connection,origin?:string) {
  if (!connection.source_id) throw new Error('无法确认查询来源，请刷新连接后重试。');
  return path+'?source='+connection.source_id+(origin?'&origin='+encodeURIComponent(origin):'');
}
export async function recordQuery(connection:Connection,query:Query,duration:number,count:number) {
  try { savable(query); } catch { return; }
  await post(scoped(endpoint(connection.id,'history'),connection), {query,duration,count});
}

export function QueryLibrary({ connection, current, onOpen }: Props) {
  const connectionId=connection.id;
  const { message } = App.useApp();
  const [kind, show] = useState<Kind>();
  const [error,setError,feedback]=useFailure();
  const [other, setOther] = useState(false);
  const [groupId,setGroupId] = useState<string>();
  const [restore,setRestore] = useState<Entry>();
  const [entries, setEntries] = useState<Entry[]>([]);
  const groups = other ? groupBySource(entries) : [];
  const group = groups.find(g=>g.id===groupId) ?? groups[0];
  const rows = other ? group?.entries ?? [] : entries;
  const [loading, setLoading] = useState(false);
  const [keyword, search] = useState('');
  const [db, setDb] = useState<string>();
  const [coll, setColl] = useState<string>();
  const [page, setPage] = useState(1);
  const [title, setTitle] = useState('');
  const [edit, setEdit] = useState<{id?:string; query?:Query}>();
  const [saving,setSaving] = useState(false);
  const sequence = useRef(0);
  const favorites = endpoint(connectionId,'favorites');
  const isHistory = kind === 'history';
  async function refresh(section: Kind) {
    const request = ++sequence.current;
    setLoading(true); setError('');
    try {
      const data = await api<{items:Entry[]}>(scoped(endpoint(connectionId,section),connection)+(other?'&scope=other':''));
      if (request === sequence.current) setEntries(data.items);
    } catch (e) { if (request === sequence.current) setError(e); }
    finally { if (request === sequence.current) setLoading(false); }
  }
  useEffect(() => {
    if (kind) { setEntries([]); setGroupId(undefined); resetFilter(); void refresh(kind); }
    return () => { sequence.current++; };
  },[kind,other,connection.source_id]);
  function resetFilter(){search('');setDb(undefined);setColl(undefined);setPage(1);}
  function close(){
    ++sequence.current; show(undefined);setOther(false);setRestore(undefined);setEntries([]);setLoading(false);
  }
  function start(query?: Query, existing?: Entry) {
    try {
      const saved = existing ? existing.query : savable(query ?? current());
      setTitle(existing?.name ?? saved.database + '.' + saved.collection);
      setEdit(existing ? {id:existing.id} : {query:saved});
    } catch (e) { void message.error(errorText(e)); }
  }
  async function change(url:string,method:'PATCH'|'DELETE'|'POST',body?:object) {
    const request=sequence.current;
    setSaving(true);
    try {
      await api(scoped(url,connection,other?group?.id:undefined),{method,body:body ? JSON.stringify(body) : undefined});
      if(request!==sequence.current)return;
      setEdit(undefined);
      if (kind) await refresh(kind);
      void message.success(method === 'DELETE' ? '已删除' : '收藏已保存');
    } catch (e) { void message.error(errorText(e)); }
    finally { setSaving(false); }
  }
  async function load(row:Entry) {
    const request = ++sequence.current;
    setLoading(true); setError('');
    try {
      if (originOf(row)!==(other?group?.id:connection.source_id))
        throw new Error('记录来源已变化，请重新选择。');
      const query=restoreConditions(row);
      const list=await api<ConnectionList>('/connections');
      if(request!==sequence.current)return;
      const latest=list.connections.find(c=>c.id===connectionId);
      if (!latest || latest.source_id!==connection.source_id || latest.updated_at!==connection.updated_at)
        throw new Error('连接已变化，请刷新连接并重新核对来源。');
      const path = connectionPath(connectionId) + '/databases/' + pathPart(query.database) + '/collections';
      const result = await api<{collections:{name:string}[];has_more:boolean}>(path);
      if (request !== sequence.current) return;
      if (!result.has_more && !result.collections.some(c => c.name === query.collection)) {
        void message.warning('目标集合不存在或当前账号无权查看，请检查查询目标');
      }
      close(); onOpen(query);
    } catch (e) {
      if (request === sequence.current) { setRestore(undefined); setError(e); }
    } finally { if (request === sequence.current) setLoading(false); }
  }
  const options = (field:'database'|'collection') => [...new Set(rows.filter(r => field === 'database' || !db || r.query.database === db)
    .map(r => r.query[field]))].sort().map(value => ({value,label:value}));
  const needle = keyword.trim().toLowerCase();
  const filtered = rows.filter(r => (!db || r.query.database === db) && (!coll || r.query.collection === coll)
    && (!needle || ((r.name ?? '') + JSON.stringify(r.query)).toLowerCase().includes(needle)));
  const currentPage = Math.min(page, Math.max(1,Math.ceil(filtered.length/10)));
  return <>
    <Space size={0}>
      <Button size="small" type="text" icon={<HistoryOutlined />} onClick={() => show('history')}>历史</Button>
      <Button size="small" type="text" icon={<StarOutlined />} onClick={() => show('favorites')}>收藏</Button>
    </Space>
    <SideDrawer title={isHistory ? '查询历史' : '收藏查询'} width="min(540px,100vw)" open={!!kind} onClose={close} destroyOnClose
      extra={isHistory ? <Popconfirm title={other?'清空所选旧来源的个人历史？':'清空当前来源的个人历史？'} okText="清空" cancelText="取消" onConfirm={() => change(endpoint(connectionId,'history'),'DELETE')}>
        <Button type="text" danger disabled={!rows.length || saving}>清空历史</Button></Popconfirm>
        : !other && <Button type="primary" onClick={() => start()}>收藏当前查询</Button>}>
      <div className="dq-source">
        <Segmented block disabled={saving} value={other?'other':'current'}
          options={[{value:'current',label:'当前来源'},{value:'other',label:'其他来源'}]}
          onChange={value=>{setEntries([]);setOther(value==='other');}}/>
        {other ? group && <Select aria-label="选择历史来源" value={group.id} disabled={saving} className="dq-source-choice"
          onChange={id=>{resetFilter();setGroupId(id);}} options={groups.map(g=>({value:g.id,label:g.label}))}/>
          : <ConnectionTarget connection={connection}/>}
      </div>
      {error&&<FailureAlert title="查询记录读取未完成" error={error} feedback={feedback}
        action={kind&&<Button size="small" onClick={()=>void refresh(kind)}>刷新列表</Button>}/>}
      <Input placeholder="搜索名称或查询内容" allowClear value={keyword} onChange={e => {search(e.target.value);setPage(1);}} />
      <div className="dq-library-filter">
        <Select placeholder="全部数据库" showSearch allowClear value={db} options={options('database')} onChange={v => { setDb(v);setColl(undefined);setPage(1); }} />
        <Select placeholder="全部集合" showSearch allowClear value={coll} options={options('collection')} onChange={v => { setColl(v);setPage(1); }} />
      </div>
      <Spin spinning={loading}>
        {!filtered.length && !loading && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有匹配的查询" />}
        {filtered.slice((currentPage-1)*10,currentPage*10).map(row => {
          const q = row.query;
          return <article className="dq-record" key={row.id}>
            {other && <div className="dq-record-origin"><Origin row={row} compact/></div>}
            <strong>{row.name || q.database + '.' + q.collection}</strong> <Tag>{modes[q.mode]}</Tag>
            <div>{row.name && q.database + '.' + q.collection + ' · '}{new Date(row.updated_at*1000).toLocaleString()}
              {isHistory && ' · 首次加载 ' + (row.count ?? '—') + ' 条 · ' + (row.duration ?? '—') + ' ms'}</div>
            {q.mode === 'native' ? <pre>{nativeText(q)}</pre> : <JsonSnippet as="pre" label={modes[q.mode]} value={print(q.command)}/>}
            <Space wrap size={4}>
              <Button type="link" size="small" disabled={saving||loading} onClick={() => other?setRestore(row):void load(row)}>
                {other?'核对并恢复':'在新标签打开'}</Button>
              {isHistory ? !other && <Button type="text" size="small" onClick={() => start(q)}>加入收藏</Button> : <>
                <Button type="text" size="small" onClick={() => start(undefined,row)}>重命名</Button>
                {!other && <Popconfirm title="用当前查询替换这条收藏？" okText="替换" cancelText="取消" onConfirm={() => {
                  try { return change(favorites+'/'+row.id,'PATCH',{query:savable(current())}); }
                  catch (e) { void message.error(errorText(e)); }
                }}><Button type="text" size="small" disabled={saving}>更新为当前查询</Button></Popconfirm>}
              </>}
              <Popconfirm title="删除这条记录？" okText="删除" cancelText="取消" onConfirm={() => change(endpoint(connectionId,kind!)+'/'+row.id,'DELETE')}>
                <Button type="text" size="small" danger disabled={saving}>删除</Button>
              </Popconfirm>
            </Space>
          </article>;
        })}
      </Spin>
      <Pagination size="small" hideOnSinglePage showSizeChanger={false} pageSize={10} total={filtered.length} current={currentPage} onChange={setPage} />
    </SideDrawer>
    <AppModal open={!!restore} title="核对查询来源" okText="恢复查询条件" cancelText="取消" confirmLoading={loading}
      onCancel={()=>{sequence.current++;setLoading(false);setRestore(undefined);}} onOk={()=>restore && load(restore)}>
      {restore && <div className="dq-source-review">
        <strong>原来源</strong><Origin row={restore}/>
        <strong>当前来源</strong><ConnectionTarget connection={connection} resource={restore.query.database+' / '+restore.query.collection}/>
        <Alert showIcon type="warning" message="仅在新标签恢复查询条件，不会自动执行。"/>
      </div>}
    </AppModal>
    <AppModal open={!!edit} destroyOnClose title={edit?.id ? '重命名收藏' : '收藏查询'} okText="保存" cancelText="取消" confirmLoading={saving}
      onCancel={() => setEdit(undefined)} okButtonProps={{disabled:!title.trim()}} onOk={() => edit?.id
        ? change(favorites+'/'+edit.id,'PATCH',{name:title}) : change(favorites,'POST',{name:title,query:edit?.query})}>
      <Input aria-label="收藏名称" value={title} maxLength={256} onChange={e => setTitle(e.target.value)} />
    </AppModal>
  </>;
}

function Origin({row,compact}:{row:Entry;compact?:boolean}) {
  const source=row.source;
  if (!source) return <span>来源未记录，请核对查询目标</span>;
  return <Space wrap size={[6,3]}>
    <EnvironmentTag value={source.environment}/><bdi>{source.name}</bdi>
    <bdi>{source.target_address}</bdi>
    {source.identity_changed && <Tag color="orange">认证身份已变化</Tag>}
    {!compact && <span>{new Date(source.saved_at*1000).toLocaleString()}</span>}
  </Space>;
}
