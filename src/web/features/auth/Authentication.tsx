import { ClusterOutlined,DatabaseOutlined,KeyOutlined,ToolOutlined,UserOutlined } from '@ant-design/icons';
import { Alert,Button,Card,Form,Input,Tag,Typography } from 'antd';
import { useRef,useState } from 'react';
import { errorText,post } from '../../shared/api/api';
import Brand from '../../shared/ui/Brand';
import LocalReset from './LocalReset';
import { setupPayload } from './setupLink';
import type {SetupRequest,SetupResult} from './setupFlow';

type Credentials={username:string;password:string;confirm_password?:string};
interface Props {
 initialized:boolean;
 setupToken:string|null;
 onSetup:(values?:SetupRequest)=>Promise<SetupResult['state']>;
 notice:string;
 onLogin:()=>Promise<void>;
 onReset:(result:unknown)=>void;
 onStatusCheck:()=>Promise<void>;
}

export default function Authentication({initialized,setupToken,onSetup,notice,onLogin,onReset,onStatusCheck}:Props){
 const [form]=Form.useForm<Credentials>();
 const pending=useRef(false);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [uncertain,setUncertain]=useState(false);
 async function submit(values?:Credentials){
  if(pending.current||!!values&&uncertain)return;
  pending.current=true;
  setBusy(true);setError('');
  try{
   if(initialized){
    if(!values)return;
    await post('/auth/login',{username:values.username,password:values.password});
    await onLogin();
    return;
   }
   const result=await onSetup(values?setupPayload(values,setupToken):undefined);
   if(result!=='not-created')form.resetFields(['password','confirm_password']);
   setUncertain(result==='unknown'||result==='session-unknown');
   if(result==='unknown')setError('暂时无法确认初始化结果。请重新核对，无需再次提交密码。');
   if(result==='session-unknown')setError('管理员已创建，暂时无法确认登录状态，请重新核对。');
   if(result==='not-created')setError('当前实例尚未完成初始化，请核对后重新提交。');
  }catch(e){
   setError(errorText(e));
   if(initialized&&(e as {status?:number}).status===401){
    try{await onStatusCheck();}catch{/* Keep the login error if the status request fails. */}
   }
  }finally{pending.current=false;setBusy(false);}
 }
 return <div className="auth-shell"><div className="auth-story"><Brand/><div><div className="eyebrow">YOUR DATABASES. ONE WORKSPACE.</div><h1>专注 MongoDB，<br/>掌握每一个连接。</h1><p>从文档查询到集群配置，<br/>让原生数据库能力在一个工作台中清晰呈现。</p><div className="auth-capabilities"><span><DatabaseOutlined/> 多库管理</span><span><ClusterOutlined/> 集群运维</span><span><ToolOutlined/> 原生工具</span></div></div><span className="auth-footnote">独立部署 · 原生能力</span></div>
 <div className="auth-panel"><Card bordered={false} className="auth-card"><Tag color="green">{initialized?'管理员登录':'首次启动'}</Tag><Typography.Title level={2}>{initialized?'登录管理工作台':'创建管理员'}</Typography.Title>
 {!initialized&&<Typography.Paragraph type="secondary">设置登录账号，随后添加 MongoDB 连接。</Typography.Paragraph>}
 {!initialized&&!setupToken&&!uncertain&&<Alert type="info" showIcon message="请使用首次设置链接" description="请在浏览器中打开启动终端显示的首次设置链接。" style={{marginBottom:20}}/>}
 {initialized&&notice&&!error&&<Alert type="info" showIcon message={notice} style={{marginBottom:20}}/>}
 {error&&<Alert type={uncertain?'warning':'error'} showIcon message={error} style={{marginBottom:20}}/>}
 <Form form={form} disabled={busy||uncertain} layout="vertical" onFinish={submit} requiredMark={false}>
 <Form.Item name="username" label="用户名" rules={[{required:true,whitespace:true,message:'请输入用户名'}]}><Input size="large" autoComplete="username" prefix={<UserOutlined/>}/></Form.Item>
 <Form.Item name="password" label="密码" extra={initialized?undefined:'密码长度为 12–1024 个字符'}
  rules={[{required:true,message:'请输入密码'},...(!initialized?[{validator:(_:unknown,password?:string)=>{
    if(password&&password.length<12)return Promise.reject(new Error('密码至少 12 个字符'));
    if(password&&password.length>1024)return Promise.reject(new Error('密码最多 1024 个字符'));
    return Promise.resolve();
  }}]:[])]}><Input.Password size="large" autoComplete={initialized?'current-password':'new-password'} prefix={<KeyOutlined/>}/></Form.Item>
 {!initialized&&<Form.Item name="confirm_password" label="确认密码" dependencies={['password']} rules={[{required:true,message:'请再次输入密码'},({getFieldValue})=>({validator(_,value){return !value||getFieldValue('password')===value?Promise.resolve():Promise.reject(new Error('两次输入的密码不一致。'));}})]}><Input.Password size="large" autoComplete="new-password" prefix={<KeyOutlined/>}/></Form.Item>}
 {!uncertain&&<Button type="primary" htmlType="submit" loading={busy} disabled={!initialized&&!setupToken} size="large" block>{initialized?'登录':'创建管理员并登录'}</Button>}</Form>
 {uncertain&&<Button type="primary" block loading={busy} size="large" onClick={()=>void submit()}>重新核对</Button>}
 {initialized&&<LocalReset disabled={busy} onComplete={onReset}/>}
 </Card></div></div>;
}
