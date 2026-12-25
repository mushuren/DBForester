import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Descriptions, Radio, Space } from 'antd';
import { AppModal } from '../../shared/ui/overlays';
import { ExportOutlined } from '@ant-design/icons';
import { responseFor } from '../../../shared/confirmation';
import type { QueryExportInput } from '../../../shared/contracts';
import { isFind, print, type Query } from '../../../shared/document-query';
import { exportReview, planExport } from '../../../shared/query-export';
import { api, ApiError, connectionPath, errorText, post } from '../../shared/api/api';
import { redact } from '../../shared/api/json';
import type { Connection } from '../../shared/types';
import { AccessButton } from '../../shared/ui/AccessButton';
import { ConnectionTarget } from '../../shared/ui/ConnectionTarget';
import { JsonPreview, JsonSnippet } from '../../shared/ui/JsonPreview';
import type { ToolInfo } from '../tools/toolStatus';

interface Props {
  query:Query;
  connection:Connection;
  reason?:string;
  stale:boolean;
  revision?:string;
  onChanged:()=>void;
  onJobs:()=>void;
}

export function QueryExport({query,connection,reason,stale,revision,onChanged,onJobs}:Props) {
  const [stage,setStage]=useState<'closed'|'scope'|'review'|'sent'>('closed');
  const [range,setRange]=useState<QueryExportInput['range']>('original');
  const [tool,setTool]=useState<ToolInfo>();
  const [refresh,setRefresh]=useState(0);
  const [posting,setPosting]=useState(false);
  const [issue,setIssue]=useState('');
  const [job,setJob]=useState('');
  const sending=useRef(false);
  const open=stage!=='closed';
  const plan=useMemo(()=>planExport({...query,range}),[query,range]);
  const restriction=stale?'查询结果已失效，请重新查询后再导出。':
    !revision?'请先核对查询目标。':reason || ('reason' in plan?plan.reason:undefined);

  // Detect the local executable only after the user opens the export dialog.
  useEffect(()=>{
    if (!open) return;
    const controller=new AbortController();
    setTool(undefined);
    void api<{tools:ToolInfo[]}>('/tools?refresh=true',{signal:controller.signal}).then(({tools})=>{
      if (!controller.signal.aborted) setTool(tools.find(t=>t.name==='mongoexport') ??
        {name:'mongoexport',version:'',available:false,unavailable_reason:'未取得 mongoexport 检测结果。'});
    }).catch(()=>{
      if (!controller.signal.aborted) setTool({name:'mongoexport',version:'',available:false,unavailable_reason:'工具检测失败，请重新检测。'});
    });
    return ()=>controller.abort();
  },[open,refresh]);

  function start() {
    if (restriction || sending.current) return;
    setTool(undefined);setRange('original');setIssue('');setJob('');setStage('scope');
  }
  const close=()=>{if(!sending.current)setStage('closed');};
  const button=<AccessButton size="small" type="text" aria-label="使用官方工具导出" reason={restriction} onClick={start}
    icon={<ExportOutlined/>}>使用官方工具导出</AccessButton>;
  if (!open || 'reason' in plan || !isFind(query) || stale || !revision) return button;

  const review=stage==='review',sent=stage==='sent';
  const restricted=!!restriction || !tool?.available;
  const submit=async()=>{
    if (!revision || sending.current || restricted || !review) return;
    sending.current=true;setPosting(true);setIssue('');
    try {
      const input:QueryExportInput={database:query.database,command:query.command,range,
        connection_revision:connection.runtime_revision!,target_revision:revision};
      const answer=await post<{id:string}>(connectionPath(connection.id)+'/jobs/query-export',
        {...input,confirmation:responseFor(exportReview(connection,input))});
      if (!answer?.id) throw new Error();
      setJob(answer.id);setStage('sent');
    } catch (error) {
      if (error instanceof ApiError && (error.status<500 || error.code==='TOOL_UNAVAILABLE')) {
        if (['TARGET_CHANGED','CONNECTION_CHANGED'].includes(error.code??'')) onChanged();
        setIssue(errorText(error));
      } else {
        setIssue('任务可能已创建，请先查看任务列表，勿重复提交。');
        setStage('sent');
      }
    } finally { sending.current=false;setPosting(false); }
  };
  const {command}=query;
  const changed=!!command.skip || !!command.limit;
  const formatLimit=(value:unknown)=>value?String(value)+' 条':'不限';
  return <>{button}
    <AppModal open centered width={640} title={sent?'导出任务':review?'核对导出任务':'使用官方工具导出'}
      onCancel={close} closable={!posting} maskClosable={!posting} keyboard={!posting}
      footer={sent?<Space><Button onClick={close}>关闭</Button>
        <Button type="primary" onClick={()=>{close();onJobs();}}>查看任务列表</Button></Space>:
        <Space wrap><Button onClick={close} disabled={posting}>取消</Button>
          {review && <Button disabled={posting} onClick={()=>{setIssue('');setStage('scope');}}>返回修改</Button>}
          <Button type="primary" disabled={restricted} loading={posting}
            onClick={review?submit:()=>setStage('review')}>{review?'确认导出':'核对导出任务'}</Button>
        </Space>}>
      <div className="dq-export-review">
        <ConnectionTarget connection={connection} resource={query.database+' / '+query.collection}/>
        {sent ? <Alert showIcon type={job?'success':'warning'} message={job?'已创建导出任务':issue}
          description={job||undefined}/> : <>
          {!tool ? <span>正在检测 mongoexport…</span> : !tool.available &&
            <Alert showIcon type="warning" message={tool.unavailable_reason || 'mongoexport 不可用，可继续导出本页。'}
              action={<Button size="small" onClick={()=>{setTool(undefined);setRefresh(x=>x+1);}}>重新检测</Button>}/>}
          {restriction && <Alert type="warning" message={restriction}/>}
          {!review && <Radio.Group value={range} onChange={e=>setRange(e.target.value)} aria-label="导出范围">
            <Radio value="original">保留原查询范围</Radio>
            <Radio value="all" disabled={!changed}>导出全部匹配结果</Radio>
          </Radio.Group>}
          {range==='all' && changed && <Alert showIcon type="warning"
            message={'导出全部匹配结果，已移除原跳过条数（'+(command.skip??0)+'）和查询上限（'+formatLimit(command.limit)+'）。'}/>}
          <JsonPreview label="筛选条件" value={print(redact(plan.filter))}/>
          <Descriptions size="small" column={2} items={[
            {key:'fields',span:2,label:'导出字段',children:plan.fields?.join('、')??'全部字段'},
            {key:'sort',span:2,label:'排序规则',children:plan.sort?<JsonSnippet label="排序规则" value={JSON.stringify(plan.sort)}/>:'未指定'},
            {key:'skip',label:'跳过条数',children:plan.skip+' 条'},
            {key:'limit',label:'查询上限',children:formatLimit(plan.limit)},
            {key:'format',span:2,label:'导出格式',children:'Canonical Extended JSON'},
          ]}/>
          <div className="dq-export-note">mongoexport 会在执行时重新读取数据。导出文件可由该连接的任务管理员下载。</div>
          {issue && <Alert type="error" message={issue} showIcon/>}
        </>}
      </div>
    </AppModal>
  </>;
}
