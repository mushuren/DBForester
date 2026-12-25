import { environments } from '../../shared/ui/connectionLabel';
import type { ConnectionEnvironment } from '../../../shared/contracts';
import { ConnectionTarget } from '../../shared/ui/ConnectionTarget';
import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Form, Input, InputNumber, Select, Space, Switch } from 'antd';
import { AppModal } from '../../shared/ui/overlays';
import { ApiOutlined } from '@ant-design/icons';
import { defaultTimeouts } from '../../../shared/command-timeouts';
import { connectionReview } from '../../../shared/admin-confirmation';
import { api, ApiError, connectionPath, errorText, parseJson, post, pretty } from '../../shared/api/api';
import { feedbackFor, type Feedback } from '../../shared/api/feedback';
import { FailureAlert, useErrorLocation } from '../../shared/ui/FailureAlert';
import { JsonEditor } from '../../shared/ui/components';
import { useReview } from '../../shared/ui/TargetInput';
import { usePendingEdit, usePendingReview } from '../../shared/workspace/pendingEdits';
import { draftComparison } from '../../shared/workspace/draftComparison';
import { topologyLabel } from '../../shared/workspace/permissionModel';
import type { Connection } from '../../shared/types';
import { DraftConnectionTest, type DraftTestResult } from './connectionTests';

type Intent='test'|'save'|'enter';
type Props={
  connections:Connection[];editing:Connection|null;revision?:number;onCancel:()=>void;
  onSaved:(connection:Connection,enter:boolean)=>void;
};

function EnvironmentField({value,onChange,id}:{
  value?:ConnectionEnvironment|null; onChange?:(value:ConnectionEnvironment|null)=>void; id?:string;
}) {
  const [custom,setCustom]=useState(()=>!!value&&!environments.some(e=>e.name===value.name&&e.color===value.color));
  return <div className="connection-form-label">
    <Select id={id} aria-label="环境标签" value={custom?'custom':value?.name||'none'}
      options={[{value:'none',label:'未标记'},...environments.map(e=>({value:e.name,label:e.name})),{value:'custom',label:'自定义'}]}
      onChange={key=>{
        setCustom(key==='custom');
        onChange?.(key==='custom'?{name:'',color:'purple'}:environments.find(e=>e.name===key)??null);
      }}/>
    {custom && value && <>
      <Input aria-label="自定义环境名称" placeholder="环境名称" maxLength={16} value={value.name}
        onChange={e=>onChange?.({...value,name:e.target.value})}/>
      <Select aria-label="环境颜色" value={value.color} onChange={color=>onChange?.({...value,color})}
        options={Object.entries({blue:'蓝色',green:'绿色',orange:'橙色',red:'红色',purple:'紫色'}).map(([value,label])=>({value,label}))}/>
    </>}
  </div>;
}

export default function ConnectionForm({connections,editing,revision,onCancel,onSaved}:Props) {
  const ask=useReview(JSON.stringify([editing?.id, revision]));
  const [form]=Form.useForm();
  const [initial]=useState(()=>({
    values:{name:editing?.name||'',environment:editing?.environment??null,uri:'',read_only:editing?.read_only||false,timeouts:{...(editing?.timeouts??defaultTimeouts)}},
    options:pretty(editing?.options||{}),
  }));
  const [options,setOptions]=useState(initial.options);
  const [advanced,setAdvanced]=useState(false);
  const [probe]=useState(()=>new DraftConnectionTest());
  const [success,setSuccess]=useState<DraftTestResult>();
  const [failure,setFailure]=useState<{title:string;error:string;feedback?:Feedback}>();
  const location=useErrorLocation(failure?.error.startsWith('连接选项')?failure.error:undefined,()=>setAdvanced(true));
  const [checking,setChecking]=useState(false);
  const [busy,setBusy]=useState<Intent>();
  const active=useRef<Intent>();
  const attempt=useRef(0);
  const values=Form.useWatch([],form);
  const pending=usePendingEdit({key:'connection-form',label:editing?'编辑连接 · '+editing.name:'新建连接',
    volatile:true,changed:draftComparison({values:values??initial.values,options},['options'])!==draftComparison(initial,['options'])});
  usePendingReview(()=>{form.getFieldInstance('name')?.focus();return true;});
  const changed=!!editing && revision!==editing.updated_at;
  const saving=busy==='save'||busy==='enter';

  function invalidate() {
    probe.invalidate();
    setSuccess(undefined);setFailure(undefined);
    if(active.current==='test'){attempt.current++;active.current=undefined;setBusy(undefined);setChecking(false);}
  }
  useEffect(()=>()=>{attempt.current++;probe.invalidate();},[probe]);
  useEffect(()=>{if(changed)invalidate();},[changed]);
  function cancel() {
    if(active.current && active.current!=='test' && !checking)return;
    attempt.current++;probe.invalidate();pending.clear();onCancel();
  }
  async function submit(intent:Intent) {
    if(active.current || changed)return;
    const id=++attempt.current;
    active.current=intent;setBusy(intent);setFailure(undefined);
    let testing=false, sent=false;
    try {
      const fields=await form.validateFields(intent==='test' ? ['uri',['timeouts','query'],['timeouts','write'],['timeouts','structure']] : undefined);
      if(id!==attempt.current)return;
      const body={...fields,options:parseJson(options,'连接选项')};
      if(editing){
        if(!fields.uri)delete body.uri;
        body.revision=editing.updated_at;
      }
      if(intent!=='save'){
        testing=true;setChecking(true);
        if(intent==='test')setSuccess(undefined);
        const result=await probe.test(signal=>post('/connections/test-draft',{
          connection_id:editing?.id,revision:body.revision,uri:body.uri,options:body.options,timeouts:body.timeouts,
        },signal),intent==='enter');
        if(id!==attempt.current)return;
        setSuccess(result);setChecking(false);
        if(intent==='test')return;
        testing=false;
      }
      if(editing)body.confirmation=await ask(connectionReview(editing,body),<ConnectionTarget connection={editing}/>);
      if(id!==attempt.current)return;
      sent=true;
      const saved=await api<{connection:Connection}>(editing?connectionPath(editing.id):'/connections',{
        method:editing?'PUT':'POST',body:JSON.stringify(body),
      });
      if(id!==attempt.current)return;
      if(!saved?.connection?.id)throw new Error('未收到保存确认。');
      pending.clear();onSaved(saved.connection,intent==='enter');
    } catch(e) {
      if(id!==attempt.current || errorText(e)==='已取消')return;
      if(e && typeof e==='object' && 'errorFields' in e){
        if((e.errorFields as {name:string[]}[]).some(f=>f.name[0]==='timeouts'))setAdvanced(true);
        return;
      }
      if(testing)setSuccess(undefined);
      if(sent && (!(e instanceof ApiError) || !e.code || e.status>=500)){
        setFailure({title:'连接保存结果待核对',error:'未收到保存确认。请先核对连接列表，勿重复保存。'});
      } else {
        setFailure({title:testing?'无法连接 MongoDB':sent?'连接保存失败':'请检查连接配置',error:errorText(e),feedback:feedbackFor(e)});
      }
    } finally {
      if(id===attempt.current){active.current=undefined;setBusy(undefined);setChecking(false);}
    }
  }
  return <AppModal title={editing?'编辑连接':'新建 MongoDB 连接'} open width={740} onCancel={cancel}
    closable={!saving||checking} maskClosable={!saving||checking} keyboard={!saving||checking}
    footer={<div className="connection-actions">
      <Button aria-label="测试连接" icon={<ApiOutlined aria-hidden/>} loading={busy==='test'} disabled={!!busy||changed} onClick={()=>submit('test')}>测试连接</Button>
      <Space wrap>
        <Button disabled={saving&&!checking} onClick={cancel}>取消</Button>
        <Button type={editing?'primary':'default'} loading={busy==='save'} disabled={!!busy||changed} onClick={()=>submit('save')}>仅保存</Button>
        <Button type={editing?'default':'primary'} loading={busy==='enter'} disabled={!!busy||changed} onClick={()=>submit('enter')}>保存并进入工作台</Button>
      </Space>
    </div>}>
    <Form form={form} layout="vertical" disabled={saving} initialValues={initial.values}
      onValuesChange={v=>{if('uri' in v || 'timeouts' in v)invalidate();}}>
      <Form.Item name="name" label="连接名称"
        extra={values?.name?.trim() && connections.some(c=>c.id!==editing?.id&&c.name===values.name.trim())
          ? '已有同名连接，请通过环境标签和目标地址区分。' : undefined} rules={[{required:true,whitespace:true,message:'请输入连接名称'}]}>
        <Input placeholder="例如：测试集群" maxLength={100}/>
      </Form.Item>
      <Form.Item name="environment" label="环境标签" validateDebounce={350} rules={[{validator:(_,value:ConnectionEnvironment|null)=>
        !value||/^\S(?:.*\S)?$/.test(value.name)?Promise.resolve():Promise.reject(new Error('请填写环境名称，首尾不能有空格'))}]}>
        <EnvironmentField/>
      </Form.Item>
      <Form.Item name="uri" label={editing?'MongoDB URI（留空保留原凭据）':'MongoDB URI'} rules={editing?[]:[{required:true,message:'请输入 MongoDB URI'}]}>
        <Input.Password autoComplete="new-password" placeholder="mongodb://user:password@host:27017/?authSource=admin"/>
      </Form.Item>
      <Form.Item name="read_only" label="只读保护" valuePropName="checked"><Switch/></Form.Item>
      <details open={advanced} onToggle={e=>setAdvanced(e.currentTarget.open)} className="connection-advanced">
        <summary>高级配置</summary>
        <Space wrap>
          {([['query','查询'],['write','写入'],['structure','结构变更']] as const).map(([key,label])=>
            <Form.Item key={key} name={['timeouts',key]} label={label+'通信超时（秒）'}
              rules={[{required:true,type:'integer',min:1,max:86400,message:'请输入 1 至 86400 的整数'}]}>
              <InputNumber min={1} max={86400} style={{width:154}}/>
            </Form.Item>)}
        </Space>
        {advanced&&<JsonEditor {...location.editor} readOnly={saving} label="驱动连接选项（JSON，TLS 证书使用服务端已挂载路径）" value={options}
          onChange={text=>{if(text!==options){invalidate();setOptions(text);}}} height={160}/>}
      </details>
    </Form>
    {checking && <div role="status">正在测试连接…</div>}
    {changed ? <Alert showIcon type="warning" message="连接已变化，请关闭表单后重新编辑。"/> : <>
      {success&&<Alert className="draft-test-success" type="success" showIcon role="status" message={<Space wrap>
        <strong>连接成功</strong><span>{success.elapsed} ms</span><span>MongoDB {success.version||'版本未确认'}</span>
        <span>{topologyLabel(success.topology)}</span>
      </Space>}/>}
      {failure&&<FailureAlert {...failure} action={location.action}/>}
    </>}
  </AppModal>;
}
