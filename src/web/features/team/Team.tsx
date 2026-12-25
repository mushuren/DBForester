import { connectionLabel } from '../../shared/ui/connectionLabel';
import { ConnectionTarget } from '../../shared/ui/ConnectionTarget';
import { memberReview, grantReview } from '../../../shared/admin-confirmation';
import { useReview } from '../../shared/ui/TargetInput';
import { usePendingEdit,usePendingReview } from '../../shared/workspace/pendingEdits';
import { draftComparison } from '../../shared/workspace/draftComparison';
import { useRef,useState } from 'react';
import type { MemberCreateInput, MemberUpdateInput, Role } from '../../../shared/contracts';
import { Alert, App, Button, Card, Form, Input, Select, Switch, Table, Tabs, Typography } from 'antd';
import { AppModal } from '../../shared/ui/overlays';
import { api, connectionPath, errorText, listFrom, post } from '../../shared/api/api';
import { PageHeading, RoleTag } from '../../shared/ui/components';
import { useRemote } from '../../shared/workspace/useRemote';
import type { Connection, EffectiveGrant, User } from '../../shared/types';
export default function Team({connections}:{connections:Connection[]}){
 const {message}=App.useApp();const users=useRemote<unknown>('/members');const [connectionId,setConnectionId]=useState(connections[0]?.id||'');const grants=useRemote<unknown>(connectionId?connectionPath(connectionId)+'/grants':null,0,{refreshOnInvalidate:true});const [editing,setEditing]=useState<User|null>();const [form]=Form.useForm<MemberCreateInput>();const [saving,setSaving]=useState(false);const [error,setError]=useState('');const [member,setMember]=useState<string>();const [role,setRole]=useState<Role>('reader');const members=listFrom<User>(users.data,'members');
 const connection=connections.find(c=>c.id===connectionId);
 const ask=useReview(JSON.stringify([connectionId,connection?.updated_at]));
 const grantRows=listFrom<EffectiveGrant>(grants.data,'effective_grants');
 const granted=grantRows.filter(g=>g.direct_role || g.inherited_role);
 const blocked=saving||grants.loading||grants.refreshing||!!grants.error;
 const pending=useRef(false);
 const values=Form.useWatch([],form);
 const baseline=useRef<Record<string,unknown>>({});
 const pendingEdit=usePendingEdit({key:'member-form',label:editing?'编辑成员 · '+editing.username:'添加成员',volatile:true,enabled:editing!==undefined,changed:editing!==undefined&&draftComparison(values??baseline.current)!==draftComparison(baseline.current)});
 usePendingReview(()=>{if(editing===undefined)return false;form.getFieldInstance(editing?'password':'username')?.focus();return true;});
 function edit(user:User|null){baseline.current={username:user?.username||'',password:'',is_admin:user?.is_admin||false,disabled:user?.disabled||false};setError('');setEditing(user);form.resetFields();form.setFieldsValue({username:user?.username||'',password:'',is_admin:user?.is_admin||false,disabled:user?.disabled||false});}
 async function save(){
  if(pending.current)return;
  pending.current=true;
  setError('');
  let values:MemberCreateInput;
  try{values=await form.validateFields();}
  catch{
   pending.current=false;
   const first=form.getFieldsError().find(field=>field.errors.length>0);
   if(first){form.scrollToField(first.name,{block:'nearest'});form.getFieldInstance(first.name)?.focus();}
   return;
  }
  setSaving(true);
  try{
   if(editing){
    const body:MemberUpdateInput={is_admin:values.is_admin,disabled:values.disabled,...(values.password?{password:values.password}:{})};
    if(body.password||!!editing.disabled!==body.disabled||editing.is_admin!==body.is_admin){
     body.confirmation=await ask(memberReview(editing,body),<div>后台成员　<bdi>{editing.username}</bdi></div>);
     await api('/members/'+editing.id,{method:'PUT',body:JSON.stringify(body)});
    }
   }else{
    const confirmation=await ask(memberReview(null,values),<div>后台成员　<bdi>{values.username.trim()}</bdi></div>);
    await post('/members',{...values,confirmation});
   }
   form.resetFields();pendingEdit.clear();setEditing(undefined);users.reload();message.success('成员已保存');
  }catch(e){if(!(e instanceof Error&&e.message==='已取消'))setError(errorText(e));}
  finally{pending.current=false;setSaving(false);}
 }
 async function changeGrant(id:string|undefined,next:Role|null){
  const grant=grantRows.find(g=>g.user_id===id);
  if(!connection||!grant||pending.current||blocked)return;
  const user={id:grant.user_id,username:grant.username,is_admin:grant.source==='platform_admin',disabled:grant.disabled};
  const before=grant.direct_role;
  if(before===next){message.info('授权未发生变化');return;}
  pending.current=true;setError('');setSaving(true);
  try{
   const confirmation=await ask(grantReview({...connection,read_only:grant.read_only},user,before,next),
    <ConnectionTarget connection={connection} resource={'成员　'+user.username}/>);
   await api(connectionPath(connection.id)+'/grants',{method:'PUT',body:JSON.stringify({user_id:id,role:next,confirmation})});
   grants.reload();message.success(next?'直接授权已保存':'直接授权已撤销');
  }catch(e){if(!(e instanceof Error&&e.message==='已取消')){setError(errorText(e));grants.reload();}}
  finally{pending.current=false;setSaving(false);}
 }
 return <><PageHeading refreshing={users.refreshing||grants.refreshing} title="团队与连接授权"/>{((editing===undefined&&error)||users.error)&&<Alert type="error" message={users.error||error}/>}
 <Tabs items={[{key:'members',label:'后台成员',children:<Card extra={<Button type="primary" onClick={()=>edit(null)}>添加成员</Button>}><Table rowKey="id" dataSource={members} loading={users.loading} columns={[{title:'用户名',dataIndex:'username'},{title:'平台管理员',dataIndex:'is_admin',render:v=>v?'是':'否'},{title:'状态',dataIndex:'disabled',render:v=>v?'已禁用':'启用'},{title:'操作',render:(_,u)=><Button onClick={()=>edit(u)}>编辑 / 重置密码</Button>}]} /></Card>},{key:'grants',label:'连接授权',children:<Card>
    <div className="control-row section-actions">
     <Select aria-label="授权连接" value={connectionId||undefined} onChange={setConnectionId} className="control-input" placeholder="选择连接" options={connections.map(c=>({value:c.id,label:connectionLabel(c)}))}/>
     <Select aria-label="授权成员" value={member} onChange={setMember} className="control-input" placeholder="选择成员" options={grantRows.map(g=>({value:g.user_id,label:g.username}))}/>
     <Select aria-label="直接授权" value={role} onChange={setRole} className="control-input" options={[{value:'reader',label:'只读'},{value:'editor',label:'数据编辑'},{value:'admin',label:'连接管理员'}]}/>
     <Button type="primary" disabled={!grantRows.some(g=>g.user_id===member)||!connection||blocked} onClick={()=>void changeGrant(member,role)}>保存授权</Button>
    </div>
    {grants.error&&<Alert type="error" message={grants.error}/>}
    {grantRows[0]?.read_only&&<Alert type="warning" showIcon message="此连接已开启只读保护，所有成员均无法写入。"/>}
    <Table<EffectiveGrant> rowKey="user_id" loading={grants.loading} dataSource={granted} scroll={{x:790}} columns={[
      {title:'成员',dataIndex:'username'},
      {title:'直接授权',render:(_,g)=>g.direct_role?<RoleTag role={g.direct_role}/>:'无'},
      {title:'继承来源',render:(_,g)=>g.source==='platform_admin'?'平台管理员':'—'},
      {title:'生效角色',render:(_,g)=>g.effective_role?<RoleTag role={g.effective_role}/>:g.disabled?'账号已禁用':'未授权'},
      {title:'数据写入',render:(_,g)=>g.disabled?'已禁用':g.read_only?'只读保护':g.can_write?'允许':'无权限'},
      {title:'操作',render:(_,g)=>g.direct_role?<Button danger disabled={blocked} onClick={()=>void changeGrant(g.user_id,null)}>撤销</Button>:'—'},
    ]}/>
   </Card>} ]}/>
 <AppModal open={editing!==undefined} title={editing?'编辑后台成员':'添加后台成员'} onCancel={()=>{if(!saving){form.resetFields();pendingEdit.clear();setEditing(undefined);}}} onOk={save} confirmLoading={saving} okText="保存">{error&&<Alert type="error" showIcon message={error} style={{marginBottom:16}}/>}<Form disabled={saving} layout="vertical" form={form}><Form.Item name="username" label="用户名" rules={[{required:true,whitespace:true,message:"请输入用户名"}]}><Input autoComplete="off" disabled={!!editing}/></Form.Item><Form.Item name="password" label={editing?'新密码（留空不修改）':'密码'} rules={[...(!editing?[{required:true}]:[]),{min:12,message:'至少 12 个字符'}]}><Input.Password autoComplete="new-password"/></Form.Item><Form.Item name="is_admin" valuePropName="checked" label="平台管理员"><Switch/></Form.Item><Form.Item name="disabled" valuePropName="checked" label="禁用此成员"><Switch/></Form.Item></Form><Typography.Paragraph type="secondary">平台管理员可管理全部连接及团队授权。</Typography.Paragraph></AppModal></>;
}
