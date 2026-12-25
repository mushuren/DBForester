import { ConfigProvider, Select } from 'antd';
import type { Connection } from '../types';
import { connectionLabel, type IdentifiedConnection } from './connectionLabel';
import type { ConnectionEnvironment } from '../../../shared/contracts';
import './connection-target.css';

export function EnvironmentTag({value}: {value?: ConnectionEnvironment | null}) {
  return <bdi className={'environment-tag env-' + (value?.color || 'none')}>{value?.name || '未标记'}</bdi>;
}

export function ConnectionName({connection: c, header, scope}: {connection: IdentifiedConnection; header?: boolean; scope?: string}) {
  return <span className="identified-name" title={connectionLabel(c)}>
    <EnvironmentTag value={c.environment}/>
    <bdi className={header ? 'workspace-title' : 'connection-text'}>{c.name}</bdi>
    {c.displayId && <code>#{c.displayId}</code>}
    {scope && <bdi className="header-resource" title={scope}>/ {scope}</bdi>}
  </span>;
}

export function ConnectionTarget({connection, resource, header}: {connection: Connection; resource?: string; header?: boolean}) {
  return <span className="connection-target">
    <ConnectionName connection={connection} header={header} scope={header?resource:undefined}/>
    <bdi className="target-address">{connection.target_address || '地址已隐藏'}</bdi>
    {!header && resource && <bdi className="target-resource">{resource}</bdi>}
  </span>;
}

export function ConnectionPicker({connections, current, select}: {
  connections: Connection[]; current?: Connection; select: (id:string)=>void;
}) {
  return <div className="connection-selector">
    <ConfigProvider theme={{token:{colorBgContainer:'#173c34',colorText:'#eef8f3',colorBorder:'#31564d',
      colorTextPlaceholder:'#a2bcb3',colorBgElevated:'#173c34'}}}>
      <Select aria-label="当前连接" showSearch optionFilterProp="label" value={current?.id} onChange={select}
        placeholder="选择连接" style={{width:'100%'}} popupMatchSelectWidth={320} popupClassName="connection-popup"
        options={connections.map(c=>({value:c.id,label:connectionLabel(c),connection:c}))}
        labelRender={()=>current && <ConnectionName connection={current}/>}
        optionRender={({data})=><div className="connection-option">
          <ConnectionTarget connection={data.connection}/>
          {data.value===connections[0]?.id&&<span className="connection-default-label">默认</span>}
        </div>}/>
    </ConfigProvider>
    {current && <div className="current-address" title={current.target_address}>{current.target_address}</div>}
  </div>;
}
