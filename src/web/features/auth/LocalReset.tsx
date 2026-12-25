import { productName } from '../../../shared/brand';
import {QuestionCircleOutlined,ReloadOutlined,SafetyCertificateOutlined } from '@ant-design/icons';
import { TargetInput } from '../../shared/ui/TargetInput';
import { Alert,Button,Spin } from 'antd';
import { AppModal } from '../../shared/ui/overlays';
import { useEffect,useRef,useState } from 'react';
import { api,errorText,post } from '../../shared/api/api';
import { resetConfirmation,resetPayload } from './setupLink';

export default function LocalReset({disabled,onComplete}:{disabled:boolean;onComplete:(result:unknown)=>void}){
 const [status,setStatus]=useState<{allowed:boolean;reason:string|null;pending_operations?:number}|null>(null);
 const [statusError,setStatusError]=useState('');const [statusRevision,setStatusRevision]=useState(0);
 const [open,setOpen]=useState(false);const [challenge,setChallenge]=useState<string|null>(null);
 const [confirmation,setConfirmation]=useState('');const [error,setError]=useState('');
 const [loading,setLoading]=useState(false);const [submitting,setSubmitting]=useState(false);
 const challengeRequest=useRef<AbortController|null>(null);const resetPending=useRef(false);
 const typedConfirmations=useRef(new Set(['']));
 useEffect(()=>{
  const abort=new AbortController();setStatus(null);setStatusError('');
  void api<{allowed:boolean;reason:string|null;pending_operations?:number}>('/auth/reset-status',{signal:abort.signal})
   .then(value=>{if(!abort.signal.aborted)setStatus(value);})
   .catch(e=>{if(!abort.signal.aborted)setStatusError(errorText(e));});
  return()=>abort.abort();
 },[statusRevision]);
 useEffect(()=>()=>challengeRequest.current?.abort(),[]);
 async function prepare(){
  if(resetPending.current)return;
  setOpen(true);
  if(status?.allowed!==true)return;
  challengeRequest.current?.abort();const abort=new AbortController();challengeRequest.current=abort;
  typedConfirmations.current=new Set(['']);
  setOpen(true);setChallenge(null);setConfirmation('');setError('');setLoading(true);
  try{
   const value=await api<{challenge:string;confirmation:string}>('/auth/reset-challenge',{signal:abort.signal});
   const payload=resetPayload(value.challenge,value.confirmation);
   if(!abort.signal.aborted)setChallenge(payload.challenge);
  }catch(e){if(!abort.signal.aborted)setError(errorText(e));}
  finally{if(!abort.signal.aborted)setLoading(false);}
 }
 function cancel(){
  if(resetPending.current)return;
  challengeRequest.current?.abort();setOpen(false);setChallenge(null);setConfirmation('');setError('');setLoading(false);
  typedConfirmations.current=new Set(['']);
 }
 async function reset(){
  if(resetPending.current)return;
  setError('');
  try{
   const body=resetPayload(challenge,confirmation);
   resetPending.current=true;setSubmitting(true);
   const response=await post<unknown>('/auth/reset',body);
   onComplete(response);
  }catch(e){setError(errorText(e));setChallenge(null);}
  finally{resetPending.current=false;setSubmitting(false);}
 }
 const canSubmit=!!challenge&&confirmation===resetConfirmation&&!loading&&!submitting;
 return <div className="auth-recovery">
  <Button type="text" className="auth-recovery-link" icon={<QuestionCircleOutlined/>} data-testid="reset-open" disabled={disabled} onClick={()=>void prepare()}>忘记密码？</Button>
  <AppModal open={open} centered width={520} destroyOnClose
   title={<div className="reset-heading"><span className="reset-heading-icon"><ReloadOutlined/></span><span>重置 {productName}</span></div>}
   onCancel={cancel} closable={!submitting} maskClosable={!submitting} keyboard={!submitting}
   footer={<div className="reset-actions"><Button data-testid="reset-cancel" disabled={submitting} onClick={cancel}>返回登录</Button>{status?.allowed&&<Button danger type="primary" data-testid="reset-submit" disabled={!canSubmit} loading={submitting} onClick={()=>void reset()}>清空并重新设置</Button>}</div>}>
   <div data-testid="reset-dialog">{status?.allowed!==true?<Alert type="info" showIcon data-testid="reset-restriction" message="找回管理员访问" description={statusError||status?.reason||"正在检查重置条件…"} action={statusError||status?.pending_operations?<Button onClick={()=>{cancel();setStatusRevision(value=>value+1);}}>重新检查</Button>:undefined}/>:<>
   <p className="reset-intro">重置后需重新创建管理员，并重新添加数据库连接。</p>
   <div className="reset-impact"><div className="reset-section-title">将永久删除本工具保存的</div><ul>
    <li>账号、授权与登录会话</li><li>数据库连接、连接凭据、分组显示名称与说明</li><li>审计、操作记录、任务记录、上传文件、任务产物及托管的 TLS 证书</li>
   </ul><div className="reset-preserved"><SafetyCertificateOutlined/><span>MongoDB 的业务数据、用户、角色和授权不受影响。重新连接后可按所属库查看自定义角色和直接成员。</span></div></div>
   {error&&<Alert type="error" showIcon data-testid="reset-error" message={error} className="reset-error"/>}
   {loading?<div className="reset-loading"><Spin size="small"/><span>正在获取重置确认…</span></div>
    :!challenge?<Button onClick={()=>void prepare()}>重新获取重置确认</Button>
    :<div className="reset-confirmation">
     <TargetInput rule={{level:'text',action:'清空并重新设置',label:'确认文字',expected:resetConfirmation,target:'reset'}}
      value={confirmation} disabled={submitting} inputProps={{
       id:'reset-confirmation', 'aria-label':'清空确认文字', 'data-testid':'reset-confirmation', maxLength:resetConfirmation.length,
       onPaste:event=>event.preventDefault(),onDragOver:event=>event.preventDefault(),onDrop:event=>event.preventDefault(),
      }} onManualChange={event=>{
       const input=event.nativeEvent as InputEvent, next=event.target.value;
       const typed=input.inputType==='insertText'&&input.data?.length===1&&next.length<=confirmation.length+1;
       const deleted=input.inputType?.startsWith('delete')&&next.length<confirmation.length;
       const history=['historyUndo','historyRedo'].includes(input.inputType)&&typedConfirmations.current.has(next);
       if(input.isTrusted&&!input.isComposing&&(typed||deleted||history)){
        typedConfirmations.current.add(next);setConfirmation(next);
       }else event.target.value=confirmation;
      }}/>
     <p id="reset-confirmation-help">请逐字输入，不能粘贴或拖放。此操作无法撤销。</p></div>}
   </> }</div>
  </AppModal>
 </div>;
}
