import { ReadFailure, FailureAlert, useErrorLocation } from '../../shared/ui/FailureAlert';
import { AccessHint } from '../../shared/ui/AccessButton';
import { usePendingEdit,usePendingReview,useCommandEditKind } from '../../shared/workspace/pendingEdits';
import { ExportOutlined,InfoCircleOutlined,SearchOutlined } from '@ant-design/icons';
import { Alert,Button,Card,Descriptions,Empty,Input,Select,Space,Tag,Typography } from 'antd';
import { AppModal } from '../../shared/ui/overlays';
import { useEffect,useMemo,useState } from 'react';
import { errorText,listFrom,parseJson,pretty } from '../../shared/api/api';
import { hasPlaceholder } from '../../shared/api/json';
import type { CommandEntry,Workspace } from '../../shared/types';
import CommandWorkspace from '../../shared/ui/CommandWorkspace';
import { JsonEditor,JsonPreview,PageHeading,PermissionNote,ResultView,RunButton } from '../../shared/ui/components';
import { useJsonDraft,usePageLeave } from '../../shared/workspace/activity';
import { useDraftState } from '../../shared/workspace/draftState';
import { ContextSelector,useConnectionContexts } from '../../shared/workspace/contexts';
import { useCommand } from '../../shared/workspace/useCommand';
import { useDeployment } from '../../shared/workspace/useDeployment';
import { useRemote } from '../../shared/workspace/useRemote';

export default function Catalog({connection, database, navigate}:Workspace) {
 const remote=useRemote<unknown>('/catalog');
 const cmd=useCommand(connection);
 const entries=listFrom<CommandEntry>(remote.data,'commands');
 const [search,setSearch]=useState(''),[category,setCategory]=useState<string>();
 const manager=useConnectionContexts();const [selectedName,setSelectedName]=useDraftState('selected','',{dirty:false});const selected=entries.find(e=>e.name===selectedName);
 const [text,setText,resetText,textField]=useJsonDraft('text:'+selectedName,()=>pretty(selected?.template||{}));
 const [draftDb,setDraftDb]=useDraftState('database:'+selectedName,selected?.database==='admin'?'admin':database),[node,setNode]=useDraftState('node','');
 const context=manager?.selected||'',setContext=(id:string)=>manager?.select(id,draftDb);
 const db=context?manager?.targetDatabase||draftDb:draftDb,setDb=(value:string)=>{if(context)manager?.setTarget(value);else setDraftDb(value);};
 const [listOpen,setListOpen]=useState(false);
 const [pane,setPane]=useState<'parameters'|'result'>('parameters');
 const [referenceOpen,setReferenceOpen]=useState(false),[inputError,setInputError]=useState('');
 const location=useErrorLocation(inputError);
 const [resultTarget,setResultTarget]=useState<{name:string;database:string;node?:string;context_id?:string}>();
 const showingResult=pane==='result' && !!resultTarget;
 const displayed=showingResult ? entries.find(e=>e.name===resultTarget.name) : selected;
 const categories=[...new Set(entries.map(e=>e.category))];
 const filtered=useMemo(()=>entries.filter(e=>(!category||e.category===category)&&(!search||[e.name,e.description,e.category].join(' ').toLowerCase().includes(search.toLowerCase()))),[entries,category,search]);
 const selectionVisible=filtered.some(e=>e.name===selected?.name);
 usePageLeave(()=>{setReferenceOpen(false);setInputError('');});
 const managedContext=!!selected&&['getMore','killCursors','endSessions','refreshSessions','commitTransaction','abortTransaction'].includes(selected.name);
 const blocked=manager?.canRun(context)===false&&selected?.name!=='endSessions';
 const capabilities=useDeployment(connection,db,node,text,selected?.name,'command',managedContext);
 const canExecute=!capabilities.reason&&!blocked&&connection.role==='admin'&&selected?.applicable!==false&&selected?.status!=='removed'&&!['authenticate','logout'].includes(selected?.name||'');
 const {kind:editKind,target:editTarget}=useCommandEditKind(text,db);
 const pendingEdit=usePendingEdit({key:'command:'+selectedName,label:editKind==='incomplete'?'未完成的命令编辑':'命令编辑 · '+selectedName,fields:[textField],include:!!selectedName&&!managedContext&&editKind!=='read',...editTarget,locator:{command:selectedName}});
 usePendingReview(group=>{if(!group.locator.command)return false;setSelectedName(group.locator.command);setPane('parameters');setListOpen(false);setReferenceOpen(false);return true;});
 const hasResult=cmd.loading||cmd.result!==undefined||!!cmd.error||!!cmd.outcome||!!cmd.contextId;
 useEffect(()=>{if(!hasResult&&pane==='result')setPane('parameters');},[hasResult,pane]);
 function choose(entry:CommandEntry){setSelectedName(entry.name);setListOpen(false);setPane('parameters');if(window.matchMedia('(max-width: 991px)').matches)requestAnimationFrame(()=>document.getElementById('catalog-parameters-tab')?.focus());setReferenceOpen(false);setInputError('');}
 async function execute(){
   if(!selected||!canExecute)return;
   try{
     if(blocked)throw new Error('上下文已结束或待核对，不能继续执行。');
     if(managedContext&&!context)throw new Error('请填写此操作所属的上下文 ID。');
     const body=managedContext?{[selected.name]:1}:parseJson(text);
     if(hasPlaceholder(body))throw new Error('请先填写参数模板中的占位符。');
     setInputError('');
     let dispatched=false;
     await cmd.run(db,body,{mode:'command',node,context_id:context||undefined,...pendingEdit.commandOptions(),
       onDispatch:target=>{dispatched=true;setResultTarget(target);setPane('result');}});
     if(!dispatched && hasResult)setPane('result');
   }catch(e){setInputError(errorText(e));}
 }

 const navigation=<>
   <div className="catalog-navigation-header"><strong>命令列表</strong><span>{filtered.length} 项</span></div>
   <div className="catalog-filters">
     <Input allowClear prefix={<SearchOutlined/>} aria-label="搜索命令" placeholder="搜索名称或功能" value={search} onChange={e=>setSearch(e.target.value)}/>
     <Select allowClear aria-label="命令分类" placeholder="全部分类" value={category} onChange={setCategory} options={categories.map(value=>({value,label:value}))}/>
   </div>
   <div className="catalog-command-list" role="region" aria-label="命令列表" tabIndex={-1} onKeyDown={event=>{
     if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
     const buttons=[...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-command]')];
     const current=buttons.indexOf(event.target as HTMLButtonElement);if(current<0)return;
     event.preventDefault();
     const index=event.key==='Home'?0:event.key==='End'?buttons.length-1:Math.max(0,Math.min(buttons.length-1,current+(event.key==='ArrowDown'?1:-1)));
     buttons[index]?.focus({preventScroll:true});buttons[index]?.scrollIntoView({block:'nearest'});
   }}>
     {remote.loading?<div className="catalog-list-status" role="status">加载命令…</div>:filtered.length?filtered.map((entry,index)=><button
       type="button" className="command-choice catalog-command-choice" key={entry.name} data-command={entry.name}
       aria-pressed={selected?.name===entry.name} tabIndex={selectionVisible?(selected?.name===entry.name?0:-1):(index===0?0:-1)}
       title={entry.name+' · '+entry.description} onClick={()=>choose(entry)}>
       <span className="command-choice-name">{entry.name}</span><span className="command-choice-description">{entry.description}</span>
     </button>):<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有匹配的命令"/>}
   </div>
 </>;

 return <>
   <PageHeading refreshing={remote.refreshing||capabilities.refreshing} title="MongoDB 命令目录" extra={<Tag>{entries.length} 项能力记录</Tag>}/>
   <PermissionNote connection={connection} admin/><ReadFailure query={remote} title="命令目录加载失败"/>
   <Button className="catalog-mobile-toggle" aria-expanded={listOpen||!selected} onClick={()=>setListOpen(value=>!value)}>{listOpen?'收起命令列表':selected?'更换命令 · '+selected.name:'选择命令'}</Button>
   <CommandWorkspace fixed className={selected&&!listOpen?'catalog-list-collapsed':''} navigation={navigation} navigationLabel="命令导航">
     <Card className="command-operation catalog-operation" title={<div className="catalog-operation-title"><span title={displayed?.name}>{displayed?.name || (showingResult ? resultTarget.name : '选择命令')}</span>{displayed?.destructive&&<Tag color="orange">变更操作</Tag>}</div>}
       extra={displayed&&<Space size={4}><Button type="text" size="small" icon={<InfoCircleOutlined/>} onClick={()=>setReferenceOpen(true)}>说明</Button>{displayed.documentation&&<Button type="text" size="small" icon={<ExportOutlined/>} href={displayed.documentation} target="_blank" rel="noreferrer" aria-label="官方文档" title="官方文档"/>}</Space>}>
       <div className="catalog-tabs" role="tablist" aria-label="命令操作" onKeyDown={event=>{if(['ArrowLeft','ArrowRight'].includes(event.key)&&hasResult){event.preventDefault();const next=pane==='parameters'?'result':'parameters';setPane(next);document.getElementById('catalog-'+next+'-tab')?.focus();}}}>
         <button type="button" role="tab" id="catalog-parameters-tab" aria-controls="catalog-parameters" aria-selected={pane==='parameters'} onClick={()=>setPane('parameters')}>参数</button>
         <button type="button" role="tab" id="catalog-result-tab" aria-controls="catalog-result" aria-selected={pane==='result'} disabled={!hasResult} onClick={()=>setPane('result')}>执行结果{cmd.loading&&' · 执行中'}</button>
       </div>
       <section id="catalog-parameters" role="tabpanel" aria-labelledby="catalog-parameters-tab" className="catalog-panel catalog-parameters" hidden={pane!=='parameters'}>
         {selected?<>
           <div className="catalog-form-scroll">
             <div className="catalog-command-info">
               <Typography.Paragraph>{selected.description}</Typography.Paragraph>
               {(selected.status==='removed'||selected.applicable===false)&&<Alert type="info" showIcon message={selected.reason||selected.availability||'此能力不适用于当前基线'}/>}
               {selected.status==='driver_managed'&&<Alert type="info" message={managedContext?'此操作使用上下文 ID，由驱动管理游标与会话。':'此能力由驱动托管生命周期'} action={<Button size="small" onClick={()=>navigate(['authenticate','logout'].includes(selected.name)?'connections':'sessions')}>打开管理页面</Button>}/>}
               {capabilities.decision.reason&&<Alert type="warning" showIcon message={capabilities.decision.reason} action={capabilities.retry&&<Button size="small" onClick={capabilities.retry}>重新检测</Button>}/>}
               {!!capabilities.decision.required?.length && capabilities.decision.state==='available' &&
                 <Typography.Text type="secondary">当前命令需要 {capabilities.decision.required.join('、')}</Typography.Text>}
               {inputError&&<div className="catalog-input-error"><FailureAlert title="命令尚未执行" error={inputError}
                 action={location.action}/></div>}
             </div>
             <div className="control-row catalog-fields">
               <Input aria-label="命令执行数据库" value={db} onChange={e=>setDb(e.target.value)} addonBefore="执行数据库" className="control-input"/>
               <Input value={node} onChange={e=>setNode(e.target.value)} placeholder="目标节点 host:port（可选）" className="control-input"/>
               <ContextSelector value={context} onChange={setContext}/>
             </div>
             <div className="catalog-editor"><JsonEditor label="命令参数 · Extended JSON" value={text} {...location.editor} onChange={v=>{setInputError('');setText(v);}} readOnly={managedContext} fill active={pane==='parameters'}/></div>
           </div>
           <div className="catalog-actions"><AccessHint label="执行命令" reason={capabilities.reason}><RunButton disabled={!canExecute} loading={cmd.loading} onClick={execute}>执行命令</RunButton></AccessHint><Button onClick={()=>{resetText(pretty(selected.template));setInputError('');}}>恢复参数模板</Button></div>
         </>:<div className="catalog-placeholder"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="选择一条命令，填写参数"/></div>}
       </section>
       <section id="catalog-result" role="tabpanel" aria-labelledby="catalog-result-tab" className="catalog-panel catalog-results" hidden={pane!=='result'}>
         {hasResult&&<><div className="catalog-result-target">{resultTarget?.name} · {resultTarget?.database}
           {resultTarget?.node && ' · '+resultTarget.node}{resultTarget?.context_id && ' · '+resultTarget.context_id}</div><ResultView active={pane==='result'} outcome={cmd.outcome} writeErrors={cmd.writeErrors} contextId={cmd.contextId} onNext={cmd.next} onClose={cmd.closeCursor} result={cmd.result} feedback={cmd.feedback} error={cmd.error} loading={cmd.loading}/></>}
       </section>
     </Card>
   </CommandWorkspace>
   <AppModal title={displayed?.name+' · 命令说明'} open={referenceOpen} onCancel={()=>setReferenceOpen(false)} footer={null} width={880} destroyOnClose className="command-reference-modal">
     {displayed&&<>
       <Typography.Paragraph>{displayed.description}</Typography.Paragraph>
         <Descriptions size="small" column={2} items={[{key:'category',label:'分类',children:displayed.category},{key:'target',label:'适用目标',children:displayed.target||'参见说明'},{key:'execution',label:'执行方式',children:displayed.execution||'原生命令'}]}/>
         {displayed.page_entry&&displayed.page_entry.page!=='catalog'&&<Space className="section-actions"><Button onClick={()=>navigate(displayed.page_entry!.page)}>打开{displayed.page_entry.label}</Button></Space>}
         {displayed.permissions&&<details className="parameter-details"><summary>执行权限要求</summary><Typography.Paragraph>{displayed.permissions.platform}</Typography.Paragraph><Typography.Text strong>MongoDB 权限动作：</Typography.Text><Space wrap>{displayed.permissions.mongodb.actions.map(action=><Tag key={action}>{action}</Tag>)}</Space><Typography.Paragraph style={{marginTop:12}}>{displayed.permissions.mongodb.conditional}</Typography.Paragraph><JsonPreview label="MongoDB 资源权限" value={pretty(displayed.permissions.mongodb.resources)}/>{!displayed.permissions.mongodb.actions_are_complete&&<Typography.Paragraph type="secondary">上述动作是权限定位提示，完整授权条件仍以命令参数、资源范围与服务器检查为准。</Typography.Paragraph>}<a href={displayed.permissions.mongodb.authorization_url} target="_blank" rel="noreferrer">MongoDB 官方权限说明</a></details>}
         {displayed.validation&&<details className="parameter-details"><summary>真实环境验证记录 <Tag color={displayed.validation.status==='integration_passed'?'green':'default'}>{displayed.validation.status==='integration_passed'?'已实测对应场景':displayed.validation.status==='not_applicable'?'不适用':'尚未逐项实测'}</Tag></summary><Descriptions size="small" column={2} items={[{key:'version',label:'服务器版本',children:displayed.validation.server_version||'未记录'},{key:'time',label:'验证时间',children:displayed.validation.checked_at||'未记录'},{key:'topologies',label:'已测拓扑',children:displayed.validation.topologies.join(' / ')||'未记录'}]}/><Typography.Paragraph>{displayed.validation.scope}</Typography.Paragraph>{displayed.validation.evidence.length>0&&<><Typography.Text strong>对应证据</Typography.Text><JsonPreview label="验证依据" format="text" value={displayed.validation.evidence.join('\n')}/></>}{!!displayed.validation.negative_tests?.length&&<><Typography.Text strong>异常场景</Typography.Text><JsonPreview label="反例验证" format="text" value={displayed.validation.negative_tests.join('\n')}/></>}</details>}
         {displayed.availability&&<Typography.Paragraph type="secondary">{displayed.availability}</Typography.Paragraph>}
         {displayed.parameters!==undefined&&<details className="parameter-details"><summary>参数说明</summary><JsonPreview label="参数说明" format={typeof displayed.parameters==='string'?'text':'json'} value={typeof displayed.parameters==='string'?displayed.parameters:pretty(displayed.parameters)}/></details>}
         <Typography.Paragraph type="secondary">权限与运行条件由 MongoDB 核验。无法执行的命令会保留原始错误类别；不会自动重试变更。</Typography.Paragraph>

     </>}
   </AppModal>
 </>;
}
