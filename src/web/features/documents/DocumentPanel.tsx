import { toolRule } from '../../../shared/tool-permissions';
import { QueryExport } from './QueryExport';
import { currentForCopy } from './completeDocument';
import { bulkCommand, bulkPageCount, bulkResult, captureScope, checkScope, type BulkScope } from './bulkScope';
import { redact } from '../../shared/api/json';
import { MatchCount } from './MatchCount';
import { ConnectionTarget } from '../../shared/ui/ConnectionTarget';
import { FailureAlert, useErrorLocation } from '../../shared/ui/FailureAlert';
import { blocked, collection as needCollection, relatedTargets } from '../../../shared/permissions';
import { aggregateRule } from '../../../shared/aggregate-permissions';
import { AccessSummary } from '../../shared/ui/AccessSummary';
import { AccessButton, AccessHint, accessItem } from '../../shared/ui/AccessButton';
import { usePermissions } from '../../shared/workspace/usePermissions';
import { useDocumentTarget } from './useDocumentTarget';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Dropdown, Empty, InputNumber, Space, Tabs } from 'antd';
import { AppModal, useAppConfirm } from '../../shared/ui/overlays';
import { DownOutlined, PlusOutlined, UpOutlined } from '@ant-design/icons';
import { draftCommandKind, pipelineEditTarget } from '../../../shared/command-read';
import { blankConditions, fromPipeline, isFind, isWrite, nativeText, parseField, parseNative, print, sameTarget, toConditions, toPipeline, type Doc, type Query, type QueryMode, type Target } from '../../../shared/document-query';
import { ApiError, connectionPath, errorText, parseJson, post, rowsFrom } from '../../shared/api/api';
import type { Connection, Execution } from '../../shared/types';
import { JsonEditor, JsonPreview, JsonSnippet, ResultView, RunButton } from '../../shared/ui/components';
import { useJsonDraft, usePageActive, usePageActivity, usePageLeave } from '../../shared/workspace/activity';
import { initializeDrafts, useDraftState } from '../../shared/workspace/draftState';
import { useCommand } from '../../shared/workspace/useCommand';
import { usePendingEdit, usePendingReview } from '../../shared/workspace/pendingEdits';
import { loadOriginalDocument, readCurrentDocument, replacementCommand, singleWriteStatus } from './documentEdit';
import { appendBatch, emptyWindow, matchesQuery, orderBy, type Snapshot } from './resultModel';
import Results, { type Cell } from './Results';
import { collectFields, complete, fragment, applyShortcut, type Shortcut } from './queryAssist';
import { DocumentConflict } from './DocumentConflict';
import { copyText } from '../../shared/ui/clipboard';
import { QueryLibrary, recordQuery } from './QueryLibrary';
import { useDocumentPreview } from './DocumentPreview';
import { emptyMessage, emptyReason } from './previewModel';
import type { FilterEditor } from '../../../shared/workbench-preferences';
import { ConditionError, conditionCount } from './visualFilter';
import { FilterBuilder } from './FilterBuilder';
import { conditionReader, emptyFilter, filterText, visualForm, type FilterDraft } from './filterDraft';
import { useQueryLayout, useWorkbenchPreferences } from './WorkbenchPreferences';
import './documents.css';

import type { TabActions } from './Documents';
interface Props extends Target, TabActions { onResources?:()=>void; previewRequested:boolean; collectionType?:string; connection: Connection; selected: boolean; onIndexes:()=>void; onJobs:()=>void }
const blankUpdate = '{\n  "$set": {}\n}';
export function DocumentPanel({ onResources, selection, onObsolete, previewRequested, collectionType, onJobs, onIndexes, connection, database, collection, fields, typeHints, selected, open, seed, controls, activate, retarget }: Props) {
  const { message } = App.useApp();
  const confirmDialog = useAppConfirm();
  const pageActive = usePageActive(), activity = usePageActivity();
  const active = pageActive && selected;
  const target = { database, collection };
  const [mode, setMode] = useDraftState<QueryMode>('mode', 'query', { dirty:false });
  const [form, setForm, resetForm, clearForm] = useDraftState<FilterDraft>('conditions', blankConditions);
  const conditions=useMemo(()=>conditionReader({database,collection},form),[database,collection,form]);
  const preference=useWorkbenchPreferences();
  const [style,setStyle]=useDraftState<FilterEditor|undefined>('filter-editor',undefined,{dirty:false});
  const [problem,setProblem]=useState<ConditionError>();
  const [unsupported,setUnsupported]=useState('');
  const [statement,setStatement]=useState<string>();
  const editorMode=typeof form.filter==='string'?style??preference.value.editor:'visual';
  const visual=useMemo(()=>{
    if(editorMode==='json')return;
    try{return {group:visualForm(form.filter)};}
    catch(e){return {reason:errorText(e)};}
  },[form.filter,editorMode]);
  useEffect(()=>{
    if(!active||!preference.loaded)return;
    if(visual?.reason){setUnsupported(visual.reason);setStyle('json');}
    else if(!style)setStyle(editorMode);
  },[active,style,preference.loaded,editorMode,visual]);
  const [native, setNative, resetNative] = useJsonDraft('native', '');
  const [pipeline, setPipeline, resetPipeline, pipelineField] = useJsonDraft('pipeline', '[]');
  const [editor, setEditor, resetEditor, clearEditor, editorField, editorInit] = useDraftState<string | undefined>('editor', undefined, { jsonPaths:[''] });
  const [writeTarget, , , , , targetInit] = useDraftState<Target & {replace?:boolean; revision?:string}>('write-target', target, { dirty:false });
  const replacing = editor !== undefined && !!writeTarget.replace;
  const [batchText, setBatchText, , batchField] = useJsonDraft('batchText', blankUpdate);
  const [batch, setBatch] = useState<BulkScope>();
  const [conflict, setConflict] = useState<{original:Doc; latest:Doc; draft:Doc}>();
  const [editing, setEditing] = useState(false);
  const editSequence = useRef(0);
  const [advanced, setAdvanced] = useState(false);
  const { panel, collapsed, height, divider, reveal, toggle } = useQueryLayout(mode, active);
  const [size, setSize] = useState(25);
  const [data, setData] = useState<Snapshot>();
  const [details, setDetails] = useState<'query' | 'explain' | 'write'>();
  const [written, setWritten] = useState<boolean|string>(false);
  const [paging, setPaging] = useState(false);
  const query = useCommand(connection), operation = useCommand(connection);
  const processing = query.loading || operation.loading || editing || paging;
  const binding=useDocumentTarget(connection.id,target,active,query.release,selection);
  useEffect(()=>{
    if(binding.issue?.stale){
      fields.delete(JSON.stringify([database,collection]));
      typeHints.delete(JSON.stringify([database,collection]));
      onObsolete();
    }
  },[binding.issue?.stale,database,collection]);
  const plannedQuery=useMemo(()=>{
    if(mode==='query')return;
    try{return mode==='native'?parseNative(native,database):fromPipeline(target,pipeline);}
    catch{return;}
  },[mode,native,pipeline,database,collection]);
  const queryRule=(q?:Query)=>q && !isFind(q)
    ? aggregateRule(q.database,q.collection,q.command.pipeline)
    : {needs:[needCollection('find',q?.database,q?.collection)]};
  const access=usePermissions(active?connection:undefined,database,collection,'',relatedTargets(target,queryRule(plannedQuery)));
  const {insert,update,remove}=access.operations;
  const editAccess=access.check({write:true,primary:true,needs:[needCollection('find'),needCollection('update')]});
  const saveReason=blocked(replacing?editAccess:insert);
  const runAccess=collectionType==='view' && plannedQuery && isWrite(plannedQuery) ?
    {state:'unsupported' as const,reason:'视图仅支持只读浏览。'} : access.check(plannedQuery && !isFind(plannedQuery)
    ? aggregateRule(plannedQuery.database,plannedQuery.collection,plannedQuery.command.pipeline,access.context.deployment)
    : queryRule(plannedQuery));
  const preview = useDocumentPreview({
    connection, target, type:collectionType, permission:access.operations.find,
    active, requested:previewRequested && !seed, revision:binding.revision, invalid:!!binding.issue,
    idle:!!collection && !data && !processing && !query.error && !batch && editor===undefined &&
      mode==='query' && emptyFilter(form.filter) && form.sort.trim()==='{}' && form.projection.trim()==='{}' &&
      !form.skip && !form.limit && !written,
    onChanged:binding.invalidate, learn, run:()=>void run(),
  });
  const busy = processing || preview.pending;
  const view = collectionType === 'view';
  const writeRestriction = view ? '视图仅支持只读浏览。' : preview.sample ? '退出预览后再进行文档写入。' :
    collection && active && collectionType===undefined ? '正在确认集合类型。' : undefined;
  const canWrite = !!binding.revision && !writeRestriction;
  useEffect(() => {
    if (active && access.operations.find.state==='denied') {
      fields.delete(JSON.stringify([database,collection]));
      typeHints.delete(JSON.stringify([database,collection]));
      if (data && isFind(data.query)) {setData(undefined); query.release();}
    }
  }, [active, access.operations.find.state, database, collection, data]);
  const guard={target_revision:binding.revision,onTargetChanged:binding.invalidate};
  const allowSave=canWrite && !saveReason && writeTarget.revision===binding.revision && sameTarget(writeTarget,target);
  const targetNotice=binding.issue && <Alert type="warning" showIcon message={binding.issue.message}
    action={binding.issue.stale?<Button size="small" onClick={()=>open(target)}>新建查询</Button>:
      <Button size="small" onClick={binding.retry}>重新核对</Button>} />;
  const pipelineSummary = useMemo(() => {
    try { return JSON.stringify(fromPipeline(target,pipeline).command.pipeline); } catch { return pipeline; }
  }, [pipeline,database,collection]);
  const pipelineKind = draftCommandKind(pipelineSummary, true);
  const pipelineEdit = usePendingEdit({ key:'pipeline', label:pipelineKind === 'incomplete' ? '未完成的命令编辑' : '写入聚合',
    fields:[pipelineField], include:pipelineKind !== 'read', ...pipelineEditTarget(pipelineSummary, database, collection), locator:{ kind:'pipeline' } });
  const documentEdit = usePendingEdit({ key:'document', label:replacing ? '替换文档' : '新增文档', fields:[editorField], ...writeTarget, locator:{kind:'document'} });
  const batchEdit = usePendingEdit({key:'batch', label:'批量更新文档', fields:[batchField], locator:{kind:'batch'}});
  usePendingReview(group => {
    activate();
    if (group.locator.kind === 'pipeline') { setMode('aggregate'); reveal('aggregate'); return true; }
    if (group.locator.kind === 'batch') {
      setMode('query');
      try { setBatch(captureScope(conditions(),connection,binding.revision)); }
      catch (e) { reveal('query'); if (!showProblem(e)) query.setError(e); }
      return true;
    }
    return group.locator.kind === 'document' && editor !== undefined;
  });
  usePageLeave(() => {
    editSequence.current++; setEditing(false); setConflict(undefined); setBatch(undefined); setDetails(undefined); setStatement(undefined); setProblem(undefined);
    clearForm(); clearEditor();
  });
  // Initial inputs belong to this new tab. Remounting never replays a query.
  const initialized = useRef(false);
  const [startup,setStartup]=useState<Query>();
  useEffect(() => {
    if (!seed || initialized.current) return;
    initialized.current = true;
    if (seed.inputs) {
      const {mode,form,native,pipeline} = seed.inputs;
      setMode(mode); setForm(form); setNative(native); setPipeline(pipeline);
    } else if (seed.query) {
      const q = seed.query;
      setMode(q.mode);
      if (q.mode === 'native') resetNative(nativeText(q));
      else if (isFind(q)) resetForm(toConditions(q));
      else resetPipeline(toPipeline(q));
      if (seed.execute) setStartup(q);
    }
  }, []);
  useEffect(()=>{
    if(!startup || access.loading)return;
    setStartup(undefined);
    if(active) void run(seed?.execute==='explain',startup);
  },[startup,access.loading,active]);
  function clearErrors() { operation.clearFeedback(); query.setError(''); setProblem(undefined); setUnsupported(''); }
  function showProblem(error:unknown) {
    if(!(error instanceof ConditionError))return false;
    reveal('query');setProblem(error);return true;
  }
  function switchEditor(next:FilterEditor){
    clearErrors();
    try{
      if(next==='visual')visualForm(form.filter);
      else if(typeof form.filter!=='string')setForm({...form,filter:filterText(form.filter)});
      setStyle(next);
      preference.save({editor:next});
    }catch(e){
      if(next==='visual')setUnsupported(errorText(e));
      else if(!showProblem(e))query.setError(e);
    }
  }
  function inspectQuery(){
    clearErrors();
    try{setStatement(nativeText(current(),database));}
    catch(e){if(!showProblem(e))query.setError(e);}
  }
  function current(): Query {
    if (mode === 'native') return parseNative(native, database);
    if (!collection) throw new Error('请先选择集合');
    return mode === 'aggregate' ? fromPipeline(target, pipeline) : conditions();
  }
  const inputsMatch=useMemo(()=>!data || matchesQuery(data.query,current),
    [data?.query,mode,form,native,pipeline,database,collection]);
  const stale=!!data && (!inputsMatch || !!data.stale || !!binding.issue?.stale);
  const invalidateResult=()=>setData(previous=>previous && !previous.stale ? {...previous,stale:true} : previous);
  useEffect(()=>{
    if (!inputsMatch && data && !data.stale) invalidateResult();
    if (stale && !busy && query.contextId) query.release();
  },[inputsMatch,stale,data?.stale,busy,query.contextId]);

  function changeMode(next: QueryMode) {
    clearErrors();
    try {
      if (next === 'native') {
        if (collection) setNative(nativeText(current()));
      } else if (mode === 'native' && native.trim()) {
        const q = current();
        if(!isFind(q)&&next==='query')throw new Error('聚合语句请使用聚合管道，已保留原生查询。');
        if (!sameTarget(q, target)) {
          if (isFind(q)) toConditions(q); else toPipeline(q);
          open(q, {query:{...q, mode:isFind(q) ? 'query' : 'aggregate'}});
          return;
        }
        if (isFind(q)) setForm(toConditions(q));
        else {
          if (pipelineKind !== 'read') {
            const converted = toPipeline(q);
            open(q,{inputs:{form:blankConditions,mode:'aggregate',pipeline:converted,native}});
            return;
          }
          setPipeline(toPipeline(q));
        }
      }
      setMode(next);
    } catch (e) { if(!showProblem(e))query.setError(e); }
  }
  function format(field: 'filter' | 'sort' | 'projection' | 'native' | 'aggregate') {
    try {
      clearErrors();
      if (field === 'native') setNative(nativeText(current(), database));
      else if (field === 'aggregate') setPipeline(print(current().command.pipeline));
      else setForm({ ...form, [field]:print(parseField(filterText(form[field]), '查询条件')) });
    } catch (e) { query.setError(e); }
  }
  function learn(q: Query, rows: Doc[]) {
    if (!isFind(q)) return;
    const key = JSON.stringify([q.database,q.collection]);
    const hints=typeHints.get(key)??new Map<string,Set<string>>();
    const names = collectFields(rows,fields.get(key),hints);
    typeHints.set(key,hints);
    fields.delete(key); fields.set(key,names);
    if (fields.size > 32) {
      const oldest=fields.keys().next().value!;
      fields.delete(oldest);typeHints.delete(oldest);
    }
  }
  const location=useErrorLocation(query.feedback?undefined:query.error,()=>{
    reveal();
    if (/^(投影|排序)/.test(query.error)) setAdvanced(true);
  });
  function input(field: 'filter' | 'projection' | 'sort' | 'native' | 'aggregate', label: string) {
    const value = field === 'native' ? native : field === 'aggregate' ? pipeline : filterText(form[field]);
    const change = (text: string) => {
      if (query.error) query.setError('');
      if(field==='filter')setUnsupported('');
      if (field === 'native') setNative(text);
      else if (field === 'aggregate') setPipeline(text);
      else setForm(previous => ({ ...previous, [field]:text }));
    };
    const invalid = mode !== 'query' || (query.error.startsWith('投影') ? field === 'projection' : query.error.startsWith('排序') ? field === 'sort' : field === 'filter');
    return <JsonEditor {...(invalid?location.editor:{})} key={field} compact active={active} label={label} value={value} onChange={change}
      suggest={(before,after) => {
        let source = target;
        if (field === 'native') {
          try { source = parseNative(native,database); }
          catch {
            try { source = parseNative(native.replace(/\.(find|findOne|aggregate)\s*\([\s\S]*$/,'.find({})'),database); }
            catch { return complete(before,after,field,[]); }
          }
        }
        return complete(before,after,field,fields.get(JSON.stringify([source.database,source.collection])) ?? []);
      }}
      language={field === 'native' ? 'javascript' : 'json'}
      height={field === 'native' || field === 'aggregate' ? 320 : 168}
      actions={<Button type="text" size="small" onClick={() => format(field)}>格式化</Button>} />;
  }
  async function run(explain = false, override?: Query) {
    if (busy) return;
    preview.clear();
    clearErrors();
    try {
      const q = override ?? current();
      const reason=blocked(override?access.check(queryRule(q)):runAccess);
      if(reason)throw new Error(reason);
      if (q.database !== database) {
        open(q, { query:q, execute:explain ? 'explain' : 'run' });
        return;
      }
      if (!explain && isWrite(q) && (!canWrite || !sameTarget(q,target)))
        throw new Error('请先核对数据库和集合，再执行写入聚合。');
      if (q.collection !== collection) {
        if (pipelineKind !== 'read' || batchField.changed || editor !== undefined) throw new Error('请先处理当前集合的待提交编辑，或在新标签中查询');
        retarget(q);
        resetForm(blankConditions); resetPipeline('[]');
        setData(undefined); setWritten(false);
        if (explain && query.contextId) await query.closeCursor();
      }
      if (explain || isWrite(q)) {
        setWritten(false);
        const response = await operation.run(q.database, explain ? { explain:q.command, verbosity:'executionStats' } : q.command,
          explain ? {} : {...pipelineEdit.commandOptions(),...guard});
        if (response) setDetails(explain ? 'explain' : 'write');
        return;
      }
      setWritten(false);
      const start = performance.now(), executedAt=Date.now();
      const response = await query.run(q.database, q.command, {connection_revision:connection.runtime_revision});
      if (!response) { invalidateResult(); return; }
      const rows = rowsFrom(response.result);
      learn(q,rows);
      const first = { ...appendBatch(emptyWindow,rows,!!response.context_id), query:q, executedAt, duration:0, response:response.result };
      const result = await fillPage(first,0,size);
      const duration = Math.round(performance.now() - start);
      void recordQuery(connection,q,duration,result.loaded).catch(() => message.warning('查询成功，但历史记录未保存'));
      setData({ ...result,duration });
    } catch (e) {
      if (!explain) invalidateResult();
      if(showProblem(e))return;
      const error = errorText(e);
      if (/投影|排序/.test(error)) setAdvanced(true);
      reveal(); query.setError(e);
    }
  }
  // Large documents can hit the server's byte ceiling well before the page is full.
  async function fillPage(initial: Snapshot, offset: number, nextSize: number) {
    let updated = initial;
    while (offset + nextSize > updated.loaded && updated.more) {
      const result = await query.nextOwned();
      // A failed continuation cannot establish that the last loaded row was the final match.
      if (!result) return {...updated,stale:true};
      const rows = rowsFrom(result.result);
      learn(updated.query, rows);
      updated = { ...updated, ...appendBatch(updated, rows, !!result.context_id, rows.length ? offset : updated.offset), response:result.result };
      if (!rows.length) break;
    }
    return updated;
  }
  async function page(offset: number, nextSize: number) {
    const localOnly=stale || !!blocked(runAccess);
    if (busy || !data || (localOnly && offset>=data.loaded)) return;
    if (offset < data.first) { void message.info('此前页面已从缓存释放，请重新查询'); return; }
    setPaging(true);
    try {
      const updated = localOnly ? data : await fillPage(data,offset,nextSize);
      setSize(nextSize);
      setData({ ...updated, offset:offset < updated.loaded ? offset : data.offset });
    } finally { setPaging(false); }
  }
  function shortcut(action: Shortcut, cell: Cell) {
    if(blocked(runAccess))return;
    try {
      const q = current();
      if (!data || !sameTarget(q,data.query) || isFind(q) !== isFind(data.query)) throw new Error('查询目标或类型已变化');
      const next = applyShortcut(q,action,cell.path,cell.value);
      if (mode === 'native') setNative(nativeText(next,database));
      else if (mode === 'aggregate') setPipeline(toPipeline(next));
      else {
        setForm(toConditions(next));
        if (['project','asc','desc'].includes(action)) setAdvanced(true);
      }
      clearErrors(); reveal();
      void message.success('已更新查询条件，运行后生效');
    } catch (error) {
      try {
        const text = print(fragment(action,cell.path,cell.value));
        confirmDialog({ title:'无法直接修改当前查询', content:<><p>{errorText(error)}</p><JsonSnippet as="pre" label="查询片段" className="dq-fragment" value={text}/></>,
          okText:'复制条件',cancelText:'关闭',onOk:() => copyText(text) });
      } catch (e) { void message.warning(errorText(e)); }
    }
  }
  function sortBy(key: string, direction: 1 | -1) {
    if (!data || busy || blocked(runAccess)) return;
    try {
      const q = current();
      if (!sameTarget(q, data.query) || isFind(q) !== isFind(data.query) || isWrite(q)) throw new Error('查询目标或类型已变化，请重新查询');
      const sorted = orderBy(q, key, direction);
      if (mode === 'native') setNative(nativeText(sorted, database));
      else if (mode === 'aggregate') setPipeline(toPipeline(sorted));
      else setForm(toConditions(sorted));
      void run(false, sorted);
    } catch (e) { query.setError(e); }
  }
  function closeEditor() { editSequence.current++; setEditing(false); setConflict(undefined); resetEditor(); }
  function startEditor(destination: Target, snapshot?: Doc) {
    const {database,collection}=destination;
    // The immutable editor baseline already contains the complete canonical EJSON.
    if (!initializeDrafts(
      targetInit.prepare({database,collection,replace:!!snapshot,revision:binding.revision}),
      editorInit.prepare(snapshot ? print(snapshot) : '{}'),
    )) {
      operation.setError('草稿空间不足，无法打开完整文档。请先保存或关闭其他草稿，或通过官方工具导出。');
      return false;
    }
    setConflict(undefined);
    clearErrors();
    return true;
  }
  function reloadLatest() {
    if (!conflict) return;
    confirmDialog({title:'重新加载数据库当前内容？',content:'将放弃当前草稿，载入刚刚核对的文档。',
      okText:'放弃草稿并加载',cancelText:'保留草稿',okButtonProps:{danger:true},
      onOk:()=>{ startEditor(writeTarget,conflict.latest); }
    });
  }
  async function readFull(row:Doc) {
    if (!binding.revision || !data || stale || !sameTarget(target,data.query) || blocked(access.operations.find))
      throw new Error('请重新核对查询结果和读取权限。');
    const path=connectionPath(connection.id);
    return currentForCopy(data.query,row,async command=>{
      try {
        const response=await post<Execution>(path+'/execute',{
          database,command,target_revision:binding.revision,connection_revision:connection.runtime_revision,
        });
        if (response.context_id)
          void post(path+'/contexts/'+response.context_id+'/action',{action:'close'}).catch(()=>{});
        return response;
      } catch (error) {
        if (error instanceof ApiError && ['TARGET_CHANGED','CONNECTION_CHANGED'].includes(error.code??'')) binding.invalidate();
        throw error;
      }
    });
  }
  async function edit(doc: Doc) {
    if (!data || stale || !canWrite || blocked(editAccess) || !sameTarget(data.query,target)) return;
    const sequence = ++editSequence.current, revision = activity?.revision;
    const valid = () => sequence === editSequence.current && (!activity || activity.alive && activity.active && activity.revision === revision);
    const { database, collection } = data.query;
    setEditing(true); clearErrors();
    try {
      const full = await loadOriginalDocument('query', collection, doc, command =>
        post<Execution>(connectionPath(connection.id) + '/execute', { database, command }));
      if (valid()) startEditor({database,collection},full);
    } catch (e) { if (valid()) operation.setError(e); }
    finally { if (valid()) setEditing(false); }
  }
  async function checkLatest(snapshot: Doc, draft: Doc) {
    const sequence = ++editSequence.current;
    setEditing(true);
    try {
      const current = await readCurrentDocument(writeTarget.collection, snapshot, command =>
        post<Execution>(connectionPath(connection.id) + '/execute', { database:writeTarget.database, command }));
      if (sequence !== editSequence.current) return;
      if (current) setConflict({original:conflict?.original ?? snapshot,latest:current,draft});
      else {
        setConflict(undefined);
        operation.setError('文档已不存在，草稿已保留。');
      }
    } catch {
      if (sequence === editSequence.current) { setConflict(undefined); operation.setError('暂时无法核对文档，草稿已保留。请重新查询。'); }
    } finally { if (sequence === editSequence.current) setEditing(false); }
  }
  async function save() {
    if (editing || operation.loading || !allowSave) return;
    try {
      const parsed = parseJson<Doc | Doc[]>(editor || '', '文档');
      const baseline = replacing ? editorInit.baseline() : undefined;
      if (replacing && !baseline) throw new Error('无法核对原始文档，请保留草稿并重新查询。');
      const snapshot = conflict?.latest ?? (baseline ? JSON.parse(baseline) as Doc : undefined);
      const command = snapshot ? replacementCommand(writeTarget.collection, snapshot, parsed) : {insert:writeTarget.collection, documents:Array.isArray(parsed) ? parsed : [parsed]};
      setWritten(false);
      if (!snapshot) {
        if (await operation.run(writeTarget.database, command, {...documentEdit.commandOptions(),...guard})) { closeEditor(); setWritten(true); }
        return;
      }
      const pending = documentEdit.capture();
      const response = await operation.run(writeTarget.database, command, { ...guard, onOutcome: outcome => {
        if (['unknown','partial','pending'].includes(outcome)) pending.review();
      } });
      if (!response) return;
      const status = singleWriteStatus(response.result, 'replace');
      if (status === 'missing') { pending.review(); await checkLatest(snapshot, parsed as Doc); return; }
      if (status === 'unknown') { pending.review(); operation.setError('无法确认保存结果，请核对文档。'); return; }
      pending.accept();
      closeEditor();
      if (status === 'unchanged') void message.info('文档内容未变化');
      else setWritten(true);
    } catch (e) { operation.setError(e); }
  }
  // The confirmation dialog can outlive a target refresh or a permission change.
  // Check the latest committed render again immediately before dispatch.
  function liveScope(remove:boolean) {
    if (!active || !canWrite || mode!=='query' || blocked(remove?access.operations.remove:update))
      throw new Error('当前目标或权限已变化，请重新核对后操作。');
    return captureScope(conditions(),connection,binding.revision);
  }
  const latestBulk=useRef({liveScope,batchText});
  useLayoutEffect(()=>{ latestBulk.current={liveScope,batchText}; });
  async function bulk(remove: boolean) {
    if (busy || !binding.revision) return;
    clearErrors();
    try {
      const scope=liveScope(remove);
      if (!remove && !batch) { setBatch(scope); return; }
      if (!remove && batch) checkScope(batch,scope);
      const {filter}=scope;
      const expression = remove ? undefined : parseJson(batchText, '更新操作');
      const body=bulkCommand(scope,remove?{remove:true}:{remove:false,update:expression});
      const beforeDispatch=()=>{
        const latest=latestBulk.current;
        checkScope(scope, latest.liveScope(remove));
        if (!remove && batchText!==latest.batchText) throw new Error('更新表达式已变化，请重新核对后操作。');
      };
      const shown=bulkPageCount(data,size,target,filter,stale);
      const preview=<>
        <div className="dq-bulk-expressions">
          <div>筛选条件<JsonSnippet as="pre" label="筛选条件" value={print(redact(filter))}/></div>
          {!remove && <div>更新表达式<JsonSnippet as="pre" label="更新表达式" value={print(redact(expression))}/></div>}
        </div>
        <div className="dq-bulk-scope">
          <span>{shown===undefined?'当前条件暂无有效查询结果':'当前页显示 '+shown+' 条'}</span>
          <MatchCount connection={connection} target={target} revision={binding.revision} command={conditions().command}
            reason={blocked(access.operations.find)} onChanged={binding.invalidate} review/>
          <small>数据可能变化，最终影响数量以数据库写入结果为准。</small>
        </div>
      </>;
      setWritten(false);
      const response=await operation.run(database,body,{...(!remove && batchEdit.commandOptions()),...guard,connection_revision:scope.config,beforeDispatch,preview});
      if (response) {
        setBatch(undefined);
        invalidateResult();
        setWritten(bulkResult(response.result,remove) ?? true);
      }
    } catch (e) { if(!showProblem(e))operation.setError(e); }
  }
  const configured = [form.projection.replace(/\s/g, '') !== '{}' && '投影', form.sort.replace(/\s/g, '') !== '{}' && '排序', form.skip && '跳过'].filter(Boolean);
  const writeLocation=useErrorLocation(!operation.feedback&&!conflict&&(
    editor!==undefined&&operation.error.startsWith('文档')||batch&&operation.error.startsWith('更新操作')
  )?operation.error:undefined);
  const canViewIndexes=operation.feedback?.info?.category==='duplicate' && !blocked(access.operations.listIndexes)
    && !conflict && !editorField.privateChanged && !batch && editor!==undefined && sameTarget(writeTarget,target);
  const writeError = !binding.issue?.stale && (operation.error || operation.outcome === "pending") && <ResultView
    action={canViewIndexes?<Button size="small" onClick={onIndexes}>查看索引</Button>:writeLocation.action} result={operation.result} feedback={operation.feedback} error={operation.error} outcome={operation.outcome} writeErrors={operation.writeErrors} />;
  const runButton = <AccessHint reason={blocked(runAccess)} label="运行查询">
                  <RunButton loading={query.loading && !paging} disabled={!!blocked(runAccess) || busy || (!collection && mode !== 'native')} onClick={() => void run()}>运行查询</RunButton>
                </AccessHint>;
  function emptyState(exitFull:()=>void) {
    function editQuery() {
      exitFull();
      reveal();
      requestAnimationFrame(()=>{
        const field=panel.current?.querySelector<HTMLElement>('.dq-inputs .vf-field input,.dq-inputs textarea');
        field?.focus();
        field?.scrollIntoView({block:'nearest'});
      });
    }
    if (preview.pending) return preview.intro;
    if (query.loading || paging) return;
    if (operation.loading || editing) return <span role="status">正在处理操作</span>;
    if (preview.denied && mode==='query') return <div className="dq-intro">
      <strong>当前账号无法查询此集合</strong>
      <span>{access.operations.find.reason}</span>
      <AccessSummary access={access} actionsOnly/>
    </div>;
    if (query.error) return <span>本次查询未完成，请检查上方提示。</span>;
    const snapshot=preview.sample??data;
    if (!snapshot) return mode==='query'?preview.intro:<span>尚未执行查询</span>;
    const reason=emptyReason(snapshot.query,collectionType,snapshot.more);
    return <div className="dq-intro">
      <span>{emptyMessage[reason]}</span>
      {!stale && (preview.sample
        ? preview.refresh && <Button size="small" onClick={()=>void preview.refresh?.()}>刷新预览</Button>
        : <Space wrap>
          {reason==='empty' && <>
            <AccessButton size="small" decision={runAccess} onClick={()=>void run()}>刷新结果</AccessButton>
            {canWrite&&!blocked(insert)&&<Button size="small" onClick={()=>startEditor(target)}>添加首篇文档</Button>}
          </>}
          {reason!=='empty' && <Button size="small" onClick={editQuery}>修改查询</Button>}
          {reason==='unmatched' && mode==='query' &&
            <Button size="small" onClick={()=>{
              clearErrors();setForm(previous=>({...previous,filter:'{}'}));editQuery();
            }}>清除筛选条件</Button>}
        </Space>)}
    </div>;
  }
  const summary = mode === 'query' ? [
    emptyFilter(form.filter)?'无筛选':visual?.group?conditionCount(visual.group)+' 个条件':'已设置筛选', ...configured.filter(Boolean),
    '上限 ' + (form.limit ?? '不限')
  ].join(' · ') : mode === 'aggregate' ? '聚合管道' : '原生查询';
  return <div className="dq-panel" ref={panel} hidden={!selected}>
    {selected && <>
      <div className="dq-top">
        <h2>文档工作台</h2>
        {controls({form, pipeline, mode, native})}
        <Space wrap>
          <AccessButton aria-label="新增文档" decision={insert} reason={writeRestriction} icon={<PlusOutlined />} disabled={!collection || !canWrite || busy} onClick={() => { startEditor(target); }}>新增文档</AccessButton>
          <AccessHint reason={writeRestriction} label="更多文档操作"><Dropdown disabled={!!writeRestriction} trigger={['click']} menu={{items:[
            { ...accessItem('batch','按筛选批量更新',update), disabled:!!blocked(update)||!collection || !canWrite || mode !== 'query' || busy, onClick:() => void bulk(false) },
            { ...accessItem('delete','按筛选删除',remove), danger:true, disabled:!!blocked(remove)||!collection || !canWrite || mode !== 'query' || busy, onClick:() => void bulk(true) },
          ]}}><Button aria-label="更多文档操作" disabled={!!writeRestriction}>更多 <DownOutlined /></Button></Dropdown></AccessHint>
        </Space>
      </div>
      {view && <span className="dq-view-note">视图 · 只读</span>}
      {targetNotice}
      <div className="dq-layout">
        <section className="dq-query" aria-label="查询编辑区" style={{height:collapsed ? undefined : height}}
          onKeyDownCapture={e => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); void run(); }
          }}>
          <div className="dq-tabs"><Tabs activeKey={mode} onChange={key => { changeMode(key as QueryMode); }}
            items={[{key:'query',label:'条件查询'}, {key:'native',label:'原生查询'}, {key:'aggregate',label:'聚合管道'}]} />
            {!collapsed&&mode==='query'&&<div className="dq-filter-mode" role="group" aria-label="筛选编辑方式">
              <button type="button" aria-pressed={!!visual?.group} onClick={()=>switchEditor('visual')}>可视化</button>
              <button type="button" aria-pressed={!visual?.group} onClick={()=>switchEditor('json')}>JSON</button>
            </div>}
            {collapsed && <span className="dq-summary">{summary}</span>}
            {active && <QueryLibrary connection={connection} current={()=>{try{return current();}catch(e){showProblem(e);throw e;}}} onOpen={q => open(q,{query:q})} />}
            <Button type="text" size="small" aria-label={collapsed?'展开查询':'收起查询'} aria-expanded={!collapsed} icon={collapsed ? <DownOutlined /> : <UpOutlined />} onClick={toggle}>{collapsed ? '展开查询' : '收起查询'}</Button>
            {collapsed && runButton}
          </div>
          {!collapsed && <>
            <div className="dq-inputs">
              {mode === 'native' ? input('native','原生查询语句') : mode === 'aggregate' ? input('aggregate','原生聚合阶段数组') : <>
                {unsupported&&<div className="vf-notice" role="status">{unsupported}</div>}
                {visual?.group?<FilterBuilder group={visual.group} hints={typeHints.get(JSON.stringify([database,collection]))}
                  problem={problem} onInspect={inspectQuery}
                  change={group=>{clearErrors();setForm(previous=>({...previous,filter:group}));}}/>:
                  input('filter','筛选条件')}
                {advanced && <div className="dq-advanced">
                  {input('projection','投影')}{input('sort','排序')}
                  <label>跳过条数<InputNumber aria-label="跳过条数" min={0} precision={0} placeholder="0" value={form.skip} onChange={skip => setForm({...form,skip})} /></label>
                </div>}
              </>}
            </div>
            <div className="dq-run">
              {mode === 'query' && <>
                <Button type="text" aria-expanded={advanced} onClick={() => { setAdvanced(!advanced); }}>
                  更多选项{!advanced && configured.length ? ' · ' + configured.join('、') : ''} {advanced ? <UpOutlined /> : <DownOutlined />}
                </Button>
                <label>返回上限 <InputNumber aria-label="返回上限" placeholder="不限" min={1} precision={0} value={form.limit} onChange={limit => setForm({...form,limit})} /></label>
              </>}
              <div className="dq-run-buttons">
                <Button type="text" disabled={busy} onClick={() => { clearErrors(); if (mode === 'query') resetForm(); else if (mode === 'native') resetNative(); else resetPipeline(); }}>重置</Button>
                <AccessButton decision={runAccess} onClick={() => void run(true)} disabled={busy}>查看执行计划</AccessButton>
                {runButton}
              </div>
            </div>
          </>}
        </section>
        {divider}
        {written && <Alert type="success" message={(typeof written==='string'?written:'写入已完成')+'，请重新查询以查看最新数据'} closable onClose={() => setWritten(false)} action={<Button size="small" onClick={() => setDetails('write')}>查看结果</Button>} />}
        {query.error && <FailureAlert error={query.error} title={query.feedback?'查询失败':'查询未完成'} feedback={query.feedback} action={location.action}/>}
        {!collection && mode !== 'native' && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="请在顶部选择集合，或使用原生查询指定集合">
          {onResources&&<Button onClick={onResources}>打开资源</Button>}
        </Empty>}
        {!batch && editor === undefined && writeError}
      </div>
    </>}
    <AppModal open={!!statement} title="查看原生查询" footer={null} width={760} onCancel={()=>setStatement(undefined)}>
      {statement&&<JsonPreview label="原生查询" value={statement}/>}
    </AppModal>
    <Results identity={<ConnectionTarget connection={connection} header resource={database+'.'+collection}/>} visible={active && (!!collection || !!data || mode === 'native')} data={preview.sample ?? data} busy={busy}
      preview={preview.sample && <><strong>文档预览 · 最多 25 条</strong>
        <span>已返回 {preview.sample.loaded} 条</span>{preview.setting}
        <Button size="small" onClick={preview.clear}>退出预览</Button></>}
      empty={emptyState}
      expired={!!data?.more && !query.contextId}
      officialExport={active && data && <QueryExport key={data.executedAt} connection={connection} query={data.query}
        revision={binding.revision} stale={stale || !sameTarget(target,data.query)}
        reason={busy?'请等待当前操作结束。':blocked(access.check(toolRule('mongoexport',database,collection,{},access.context.deployment)))}
        onChanged={binding.invalidate} onJobs={onJobs}/>}
      onReadFull={readFull} fullReason={blocked(access.operations.find) ||
        (!binding.revision || data && !sameTarget(target,data.query) ? '请重新核对查询目标。' : undefined)}
      matchCount={data && !stale && isFind(data.query) && sameTarget(data.query,target) && binding.revision &&
        <MatchCount key={data.executedAt} connection={connection} target={target} revision={binding.revision}
          command={data.query.command} reason={blocked(access.operations.find)} onChanged={binding.invalidate}/>}
      editReason={writeRestriction || blocked(editAccess)} deleteReason={writeRestriction || blocked(remove)} queryReason={blocked(runAccess)}
      readOnly={!canWrite || stale} stale={stale} size={preview.sample ? 25 : size} onPage={page} onShortcut={shortcut} onSort={sortBy} onDetails={() => setDetails('query')} onEdit={edit}
      onDelete={async doc => {
        if (!data || stale || !canWrite || blocked(remove) || !sameTarget(data.query,target)) return;
        setWritten(false);
        const response = await operation.run(data.query.database, {delete:data.query.collection, deletes:[{q:{_id:doc._id}, limit:1}]},guard);
        if (!response) return;
        const status = singleWriteStatus(response.result,'delete');
        if (status === 'saved') setWritten(true);
        else operation.setError(status === 'missing' ? '文档已不存在，没有删除任何记录。' : '无法确认删除结果，请重新查询。');
      }} />
    {active && <>
      <AppModal open={!!details} width={900} title={details === 'explain' ? '执行计划' : '执行详情'} destroyOnClose footer={null} onCancel={() => setDetails(undefined)}>
        {details === 'query' ? <>
          {data&&<JsonPreview label="实际查询条件" value={print(data.query.command)} />}
          <ResultView result={data?.response} />
        </> :
          <ResultView result={operation.result} feedback={operation.feedback} error={operation.error} outcome={operation.outcome} writeErrors={operation.writeErrors} />}
      </AppModal>
      <AppModal destroyOnClose title={replacing ? '替换文档' : '新增文档'} open={editor !== undefined} onCancel={conflict ? ()=>setConflict(undefined) : closeEditor} onOk={save}
        confirmLoading={operation.loading||editing} width={conflict?1080:840} okText="保存"
        closable={!operation.loading&&!editing} maskClosable={!operation.loading&&!editing} keyboard={!operation.loading&&!editing}
        okButtonProps={{disabled:!allowSave}} cancelButtonProps={{disabled:operation.loading||editing}}
        footer={conflict ? <Space wrap>
          <Button disabled={busy} onClick={()=>setConflict(undefined)}>保留草稿继续编辑</Button>
          <Button disabled={busy} onClick={reloadLatest}>重新加载</Button>
          <AccessButton reason={saveReason} disabled={!allowSave} danger type="primary" loading={operation.loading||editing} onClick={save}>用草稿覆盖此版本</AccessButton>
        </Space> : undefined}>
        <Alert type="info" message={<ConnectionTarget connection={connection} resource={writeTarget.database + '.' + writeTarget.collection + ' · 支持 Extended JSON，编辑时保留原 _id'}/>} />
        {targetNotice}
        {saveReason && <Alert type="warning" message={saveReason}/>}
        {!allowSave && !saveReason && binding.revision && <Alert type="warning" message="当前目标与草稿不符，请核对目标后在新标签中操作。" />}
        {conflict ? <DocumentConflict original={conflict.original} latest={conflict.latest} draft={conflict.draft}/> :
          <JsonEditor readOnly={operation.loading||editing} label={replacing ? '替换文档' : '新增文档'} value={editor ?? ''} {...writeLocation.editor} onChange={v=>{if(writeLocation.action)operation.setError('');setEditor(v);}} height={400} />}
        {writeError}
      </AppModal>
      <AppModal destroyOnClose title="按当前筛选条件批量更新" open={!!batch} onCancel={() => setBatch(undefined)} onOk={() => void bulk(false)} width={760} okText="继续确认" okButtonProps={{disabled:!canWrite||!!blocked(update)}} confirmLoading={operation.loading}>
        {targetNotice}
        <ConnectionTarget connection={connection} resource={database+' / '+collection}/>
        {blocked(update)&&<Alert type="warning" message={blocked(update)}/>}
        <Alert type="warning" message="将更新所有匹配文档，跳过条数和返回上限不生效" description={<JsonSnippet label="批量更新筛选条件" value={JSON.stringify(redact(batch?.filter))}/>} />
        <JsonEditor label="更新操作符文档或更新管道" value={batchText} {...writeLocation.editor} onChange={v=>{if(writeLocation.action)operation.setError('');setBatchText(v);}} height={280} />
        {writeError}
      </AppModal>
    </>}
  </div>;
}
