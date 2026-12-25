import { useState } from 'react';
import { Alert, Button, Card, Collapse, Form, Input, Select, Space, Typography } from 'antd';
import { JsonEditor } from '../../shared/ui/components';
import { DatabaseInput, resourceLabel } from './PrincipalViews';
import { objectValue } from './principalModel';
import { allowedActionOptions, makeResource, resourceKind, type ResourceKind } from './principalPrivileges';
import { parseJson, pretty } from '../../shared/api/json';

export default function PrivilegeEditor({ value, onChange, database, databases, disabled, inheritanceHint = '继承角色在单独的“管理角色”操作中维护。' }: { value: string; onChange: (value: string) => void; database: string; databases: string[]; disabled: boolean; inheritanceHint?: string }) {
  const [advanced, setAdvanced] = useState<string[]>([]);
  let rows: Record<string, unknown>[] = [], error = '';
  try {
    const parsed = parseJson<unknown>(value, '直接权限');
    if (!Array.isArray(parsed) || parsed.some(row => !row || typeof row !== 'object' || Array.isArray(row))) throw new Error('直接权限应为权限对象组成的数组。');
    rows = parsed;
  } catch (e) { error = e instanceof Error ? e.message : '直接权限格式无效。'; }
  function update(index: number, patch: Record<string, unknown>) { onChange(pretty(rows.map((row, position) => position === index ? { ...row, ...patch } : row))); }
  return <div className="principal-permission-editor">
    <Typography.Paragraph type="secondary">每条权限由资源范围和允许操作组成。{inheritanceHint}</Typography.Paragraph>
    {error ? <Alert type="error" message={error} description="原始内容已保留，请在下方高级编辑中修正。" /> : <Space direction="vertical" size="middle" style={{ width: '100%' }}>{rows.map((row, index) => {
      const resource = objectValue(row.resource), kind = resourceKind(resource), actions = Array.isArray(row.actions) ? row.actions as string[] : [];
      const native = kind === 'advanced' || !Array.isArray(row.actions) || actions.some(action => typeof action !== 'string');
      return <Card size="small" key={index} title={'权限 ' + (index + 1)} extra={<Button size="small" disabled={disabled} onClick={() => onChange(pretty(rows.filter((_, position) => position !== index)))}>移除此项</Button>}>
        {native ? <Alert type="info" message={resourceLabel(resource)} description="此项使用高级定义，内容已完整保留。请展开原生 JSON 查看或修改。" /> : <>
          <Form.Item label="资源范围"><Select aria-label={'权限 ' + (index + 1) + ' 资源范围'} value={kind} disabled={disabled} onChange={(next: ResourceKind) => update(index, { resource: makeResource(next, typeof resource.db === 'string' && resource.db ? resource.db : database, typeof resource.collection === 'string' ? resource.collection : '') })} options={[{ value: 'database', label: '指定数据库（非系统集合）' }, { value: 'collection', label: '指定数据库中的集合' }, { value: 'all', label: '所有数据库的非系统集合（不含 local、config）', disabled: database !== 'admin' }, { value: 'matching', label: '跨数据库的同名集合', disabled: database !== 'admin' }, { value: 'cluster', label: '集群', disabled: database !== 'admin' }]} /></Form.Item>
          {['database', 'collection'].includes(kind) && <Form.Item label="资源所在数据库"><DatabaseInput label={'权限 ' + (index + 1) + ' 数据库'} value={typeof resource.db === 'string' ? resource.db : ''} onChange={db => update(index, { resource: { ...resource, db: db || null } })} databases={databases} disabled={disabled || database !== 'admin'} /></Form.Item>}
          {['collection', 'matching'].includes(kind) && <Form.Item label="集合名称" required><Input aria-label={'权限 ' + (index + 1) + ' 集合名称'} placeholder="填写完整集合名称" value={typeof resource.collection === 'string' ? resource.collection : ''} disabled={disabled} onChange={e => update(index, { resource: { ...resource, collection: e.target.value || null } })} /></Form.Item>}
          <Form.Item label="允许操作" required><Select aria-label={'权限 ' + (index + 1) + ' 允许操作'} mode="multiple" showSearch optionFilterProp="label" value={actions} disabled={disabled} options={allowedActionOptions(kind, actions)} placeholder="选择需要允许的操作" onChange={actions => update(index, { actions })} /></Form.Item>
        </>}
      </Card>;
    })}<Button disabled={disabled} onClick={() => onChange(pretty([...rows, { resource: { db: database, collection: '' }, actions: [] }]))}>添加权限</Button></Space>}
    <Collapse className="section-card" activeKey={error ? ['raw'] : advanced} onChange={keys => setAdvanced(typeof keys === 'string' ? [keys] : keys)} items={[{ key: 'raw', label: '高级编辑：原生权限 JSON', children: <><Typography.Paragraph type="secondary">保留未列入常用选择器的资源和动作。修改后仍需预览，由 MongoDB 检查实际适用性。</Typography.Paragraph><JsonEditor label="原生权限 JSON" value={value} onChange={onChange} readOnly={disabled} /></> }]} />
  </div>;
}
