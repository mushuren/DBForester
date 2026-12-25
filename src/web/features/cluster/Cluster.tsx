import { useErrorLocation } from '../../shared/ui/FailureAlert';
import { useEffect } from 'react';
import { usePendingEdit,usePendingReview,useCommandEditKind } from '../../shared/workspace/pendingEdits';
import { Alert,Button,Card,Input,Space,Tabs } from 'antd';
import { parseJson,pretty } from '../../shared/api/api';
import { hasPlaceholder } from '../../shared/api/json';
import type { Workspace } from '../../shared/types';
import ResourceNameInput from '../../shared/ui/ResourceNameInput';
import CommandWorkspace from '../../shared/ui/CommandWorkspace';
import { JsonEditor,PageHeading,PermissionNote,ResultView,RunButton } from '../../shared/ui/components';
import { useJsonDraft } from '../../shared/workspace/activity';
import { useDraftState } from '../../shared/workspace/draftState';
import { useDeployment } from '../../shared/workspace/useDeployment';
import { AccessHint } from '../../shared/ui/AccessButton';
import { useCommand } from '../../shared/workspace/useCommand';
import { groups, initialOperation, keepSelection, type Group, type Operation, type Selection } from './operations';
export default function Cluster({connection,database}:Workspace){
 const cmd=useCommand(connection);
 const [node,setNode]=useDraftState('node','');
 const [selection,setSelection]=useDraftState<Selection|undefined>('selection',undefined,{dirty:false});
 const group=selection?.group??'diagnostics';
 const operation=groups[group].find(op=>op.label===selection?.label)??groups[group][0];
 const [text,setText,resetText,textField]=useJsonDraft('text:'+operation.label,pretty(operation.command));
 const [targetDb,setTargetDb]=useDraftState('target:'+operation.label,operation.database==='selected'?database:'admin');
 const admin=connection.role==='admin'&&!connection.read_only;
 const {decision,reason,retry,context,entries}=useDeployment(connection,targetDb,node,text,Object.keys(operation.command)[0],operation.write?'command':'operation');
 const preserve=keepSelection(selection,node,textField.changed);
 const explanation=decision.reason || (!context.deployment ? '暂时无法确认目标部署，请重新检测。' : undefined);
 useEffect(()=>{
   if(preserve || decision.state==='checking' || !context.deployment)return;
   const next=initialOperation(context,entries,database);
   setSelection({group:next.group,label:next.operation.label,node});
 },[preserve,decision.state,context,entries,database,node,setSelection]);
 const {kind:editKind,target:editTarget}=useCommandEditKind(text,targetDb);
 const pendingEdit=usePendingEdit({key:'command:'+operation.label,label:editKind==='incomplete'?'未完成的命令编辑':operation.label,fields:[textField],include:editKind!=='read',...editTarget,locator:{group,operation:operation.label}});
 usePendingReview(item=>{
   const target=item.locator.group as Group;
   const op=groups[target]?.find(op=>op.label===item.locator.operation);
   if(!op)return false;
   choose(op,target);return true;
 });
 const hasResult=cmd.loading||cmd.result!==undefined||!!cmd.error||!!cmd.outcome||!!cmd.contextId;
 const location=useErrorLocation(!cmd.feedback?cmd.error:undefined);
 function choose(op:Operation,next=group){if(location.action)cmd.setError('');setSelection({group:next,label:op.label,node,manual:true});}
 function selectGroup(key:string){
   const next=initialOperation(context,entries,database,key as Group);
   choose(next.operation,next.group);
 }
 async function execute(){if(reason)return;try{const command=parseJson(text);if(hasPlaceholder(command))throw new Error('请先将参数模板中的占位符替换为实际值。');await cmd.run(targetDb,command,{mode:operation.write?'command':'operation',node,...pendingEdit.commandOptions()});}catch(e){cmd.setError(e);}}
 return <><PageHeading title="集群与诊断"/><PermissionNote connection={connection} admin/>
 <Tabs activeKey={group} onChange={selectGroup} items={[{key:'replica',label:'副本集'},{key:'sharding',label:'分片与均衡'},{key:'diagnostics',label:'运行诊断'},{key:'runtime',label:'运行参数'}]}/>
 <CommandWorkspace navigationLabel="集群操作导航" navigation={<><div className="command-navigation-heading">操作</div>{groups[group].map(op=><button type="button" className="command-choice" key={op.label} aria-pressed={operation.label===op.label} onClick={()=>choose(op)}>{op.label}</button>)}</>}>
   <Card className="command-operation" title={operation.label}>{explanation&&<Alert type="warning" showIcon message={explanation} action={retry&&<Button size="small" onClick={retry}>重新检测</Button>} style={{marginBottom:16}}/>}{operation.note&&<Alert type="warning" showIcon message={operation.note} style={{marginBottom:16}}/>}<div className="control-row section-actions"><div className="control-field"><label htmlFor="cluster-database">执行数据库</label><ResourceNameInput key={operation.label} id="cluster-database" value={targetDb} onCommit={db=>{choose(operation);setTargetDb(db);}} allowEmpty={false} names={['admin',database]} placeholder="选择或输入数据库名称"/></div><div className="control-field"><label htmlFor="cluster-node">目标节点</label><Input id="cluster-node" value={node} onChange={e=>setNode(e.target.value)} placeholder="host:port（可选）"/></div></div><JsonEditor {...location.editor} label={operation.label} value={text} onChange={value=>{if(value!==text){if(location.action)cmd.setError('');if(!selection?.manual)choose(operation);setText(value);}}} height={340}/><Space className="section-actions"><AccessHint reason={reason} label={'执行 '+operation.label}><RunButton disabled={!!reason||operation.write&&!admin} loading={cmd.loading} onClick={()=>{choose(operation);void execute();}}>执行 {operation.label}</RunButton></AccessHint><Button onClick={()=>{choose(operation);resetText(pretty(operation.command));}}>重置模板</Button></Space></Card>
   {hasResult&&<ResultView action={location.action} outcome={cmd.outcome} writeErrors={cmd.writeErrors} contextId={cmd.contextId} onNext={cmd.next} onClose={cmd.closeCursor} result={cmd.result} feedback={cmd.feedback} error={cmd.error} loading={cmd.loading}/>}
 </CommandWorkspace></>;
}
