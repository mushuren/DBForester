import { useState } from 'react';
import { Alert, Button, Card, Descriptions, Space, Tooltip } from 'antd';
import { SideDrawer } from './overlays';
import { CheckCircleFilled, CloseCircleFilled, ExclamationCircleFilled, LoadingOutlined, LockOutlined, StopOutlined } from '@ant-design/icons';
import { routerRequired } from '../../../shared/deployment';
import { summarize, type Decision, type PermissionState } from '../../../shared/permissions';
import { pretty } from '../api/api';
import { accessGroups, accessSummary, operationLabels, topologyLabel } from '../workspace/permissionModel';
import { usePermissions, type Access } from '../workspace/usePermissions';
import type { Connection } from '../types';
import { JsonPreview, RoleTag } from './components';

const presentation = {
  available:[CheckCircleFilled,'可用'], partial:[ExclamationCircleFilled,'部分可用'],
  denied:[LockOutlined,'无权限'], readonly:[LockOutlined,'只读保护'], unsupported:[StopOutlined,'部署不适用'],
  checking:[LoadingOutlined,'检测中'], unknown:[ExclamationCircleFilled,'权限未确认'], failed:[CloseCircleFilled,'检测失败'],
} as const satisfies Record<PermissionState,readonly [typeof LockOutlined,string]>;

export function AccessStatus({value,label}:{value:Decision;label?:string}) {
  const [Icon, state] = presentation[value.state];
  const text = <span className="access-status" data-state={value.state}><Icon aria-hidden/>{label ?? state}</span>;
  return label ? <Tooltip title={value.reason || state} trigger={['hover','focus']} mouseEnterDelay={0.5}>
    <span tabIndex={0} aria-label={label+'，'+state}>{text}</span>
  </Tooltip> : text;
}

function Identity({access}:{access:Access}) {
  const identity=access.report?.identity;
  if (!identity) return null;
  return <Descriptions size="small" column={1} items={[
    {key:'user',label:'认证账号',children:identity.users.map(u=>u.user+' @ '+u.db).join('、')},
    {key:'role',label:'数据库角色',children:identity.roles.map(r=>r.role+' @ '+r.db).join('、') || '无'},
  ]}/>;
}

export function AccessSummary({access,expanded=false,actionsOnly=false}:{access:Access;expanded?:boolean;actionsOnly?:boolean}) {
  const [open,setOpen]=useState(false);
  const {context,operations,report,previousAt,refresh,loading}=access;
  const summary=accessSummary(context,operations);
  const target=[context.database,context.collection].filter(Boolean).join('.') || '未指定数据库和集合';
  const notice = <>
    {context.deployment?.directShardRestricted && <Alert showIcon type="warning" message={routerRequired}/>}
    {context.reason && <Alert showIcon type={context.status==='failed'?'error':'warning'} message={context.reason}
      description={previousAt?'上次检测于 '+new Date(previousAt).toLocaleString()+'，结果已失效。':undefined}/>}
  </>;
  const controls=<Button type="link" size="small" aria-label="重新检测" loading={loading} onClick={()=>void refresh()}>重新检测</Button>;
  return <div className="access-summary">
    {!actionsOnly&&<>
    <Space wrap><RoleTag role={context.role}/><Space size={5}>数据库访问<AccessStatus value={summary}/></Space><span>只读保护{context.read_only?'已开启':'未开启'}</span></Space>
    {expanded && <>
      <Identity access={access}/>
      <Space wrap size={[18,8]}>{accessGroups.slice(0,6).map(({label,keys})=>
        <AccessStatus key={label} value={summarize(keys.map(key=>operations[key]))} label={label}/>)}</Space>
    </>}
    {notice}
    </>}
    <Space wrap><Button type="link" size="small" onClick={()=>setOpen(true)}>查看权限详情</Button>{controls}</Space>
    <SideDrawer title="访问权限" open={open} onClose={()=>setOpen(false)} width={620} destroyOnClose extra={controls}>
      <div className="access-summary">
        <Space wrap><RoleTag role={context.role}/><Space size={5}>数据库访问<AccessStatus value={summary}/></Space>
          <span>只读保护{context.read_only?'已开启':'未开启'}</span></Space>
        <strong>{target}</strong>
        <span className="access-note">{context.deployment?.shard?'直连分片成员':topologyLabel(context.deployment?.topology)}
          {report?.node && ' · '+report.node}{report && ' · 检测于 '+new Date(report.detected_at).toLocaleString()}</span>
        <Identity access={access}/>{notice}
        {accessGroups.map(({label,keys})=><section className="access-group" key={label}>
          <h3>{label}</h3>
          {keys.map(key=>{
            const decision=operations[key];
            return <div className="access-row" key={key}>
              <span>{operationLabels[key]}</span><AccessStatus value={decision}/>
              {decision.reason && decision.reason!==context.reason && decision.reason!==routerRequired &&
                <div className="access-note">{decision.reason}</div>}
              {decision.state==='available' && !!decision.required?.length &&
                <div className="access-note">{decision.required.join('、')}</div>}
            </div>;
          })}
        </section>)}
        {report?.identity && <details><summary>查看原始授权明细</summary>
          <JsonPreview label="有效授权" value={()=>pretty(report.identity?.privileges)}/></details>}
      </div>
    </SideDrawer>
  </div>;
}

export function TestAccess({connection,raw,elapsed,database,collection}:{
  connection:Connection;raw:unknown;elapsed?:number;database:string;collection:string;
}) {
  const access=usePermissions(connection,database,collection);
  const {version,topology}=raw as {version?:string;topology?:string};
  return <Card size="small" className="test-access">
    <Space wrap size="large"><strong>连接成功{elapsed!==undefined && ' · '+elapsed+' ms'}</strong>
      <span>MongoDB {version}</span><span>{topologyLabel(topology)}</span>
      {database && <span>{[database,collection].filter(Boolean).join('.')}</span>}</Space>
    <AccessSummary access={access} expanded/>
    <details><summary>查看原始结果</summary><JsonPreview label="连接测试结果" value={()=>pretty(raw)}/></details>
  </Card>;
}
