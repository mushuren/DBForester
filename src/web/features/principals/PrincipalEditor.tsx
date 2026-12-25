import { Alert, Button, Collapse, Form, Input, Select, Space, Typography } from 'antd';
import { JsonEditor } from '../../shared/ui/components';
import { DatabaseInput, RolePicker, RoleTags } from './PrincipalViews';
import { type PrincipalDraft, type PrincipalRecord } from './principalModel';
import PrivilegeEditor from './PrivilegeEditor';
import { GroupSelect, useGroupCatalog } from './GroupContext';

function password() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#%+=';
  let value = '';
  while (value.length < 24) for (const byte of crypto.getRandomValues(new Uint8Array(32))) {
    if (byte < Math.floor(256 / alphabet.length) * alphabet.length && value.length < 24) value += alphabet[byte % alphabet.length];
  }
  return value;
}
export default function PrincipalEditor({ draft, before, databases, onChange, disabled }: { draft: PrincipalDraft; before?: PrincipalRecord; databases: string[]; onChange: (draft: PrincipalDraft) => void; disabled: boolean }) {
  const { target, action } = draft, user = target.kind === 'users';
  const { db: groupDb, setDb, unavailable } = useGroupCatalog();
  const update = (patch: Partial<PrincipalDraft>) => onChange({ ...draft, ...patch });
  const roles = ['create', 'grant', 'revoke', 'replace_roles'].includes(action);
  return <Form layout="vertical" disabled={disabled} className="principal-editor">
    {action === 'create' && <>
      {user && <Form.Item label="认证方式"><Select aria-label="认证方式" value={draft.authentication} options={[{ value: 'password', label: '数据库密码' }, { value: 'external', label: '外部身份（$external）' }]} onChange={authentication => update({ authentication, password: '', target: { ...target, database: authentication === 'external' ? '$external' : target.database === '$external' ? 'admin' : target.database } })} /></Form.Item>}
      <Form.Item label={user ? '账号所属库（认证库）' : '角色所属库'} required help={user ? '创建此账号的数据库；访问其他数据库的权限由角色决定。' : '定义角色的数据库；跨库或集群权限需要在 admin 中定义。'}><DatabaseInput label="创建目标所属库" value={target.database} databases={databases} onChange={database => update({ target: { ...target, database } })} disabled={disabled || user && draft.authentication === 'external'} /></Form.Item>
      <Form.Item label={user ? '用户名' : '角色名'} required><Input aria-label={user ? '用户名' : '角色名'} value={target.name} autoComplete="off" onChange={e => update({ target: { ...target, name: e.target.value } })} /></Form.Item>
      {user && <Form.Item label="初始用途分组（可选）" help={unavailable || '选择角色所属库，再添加分组。与直接授予的角色合并去重。'}>
        <div className="principal-group-select">
          <DatabaseInput label="初始分组所属库" value={groupDb} onChange={setDb} databases={databases} disabled={disabled} />
          <GroupSelect label="初始用途分组" value={draft.groups ?? []} onChange={groups => update({ groups })} disabled={disabled} placeholder="可加入多个用途分组" />
        </div>
      </Form.Item>}
    </>}
    {user && (action === 'reset_password' || action === 'create' && draft.authentication === 'password') && <Form.Item label="新密码" required help={action === 'reset_password' ? '仅修改密码，保留已有角色及其他属性。' : '创建成功后可临时查看；关闭后不再保留。'}><Space.Compact style={{ width: '100%' }}><Input.Password aria-label="新密码" value={draft.password} autoComplete="new-password" onChange={e => update({ password: e.target.value })} /><Button onClick={() => update({ password: password() })}>生成密码</Button></Space.Compact></Form.Item>}
    {action === 'delete' && <Alert type="warning" showIcon message={user ? '将删除此数据库账号及其直接授权。' : '删除前须移出所有直接成员，并解除其他角色对它的引用。'} description="请在下一步核对连接、所属库和名称。" />}
    {roles && <>
      {before && <Form.Item label={user ? '当前直接角色' : '当前继承角色'}><RoleTags roles={before.roles} /></Form.Item>}
      {action === 'replace_roles' && <Alert type="warning" showIcon message={user ? '将替换全部直接角色，包括用途分组。未选中的角色将被撤销。' : '将用下方列表替换全部继承角色；空列表会撤销全部继承角色。'} />}
      {action === 'revoke' && <Typography.Paragraph type="secondary">仅撤销选中的直接角色；通过其他角色继承获得的权限可能仍然有效。</Typography.Paragraph>}
      {action === 'grant' && <Typography.Paragraph type="secondary">只追加所选角色，保留已有授权；已经拥有的角色会显示为无需变更。</Typography.Paragraph>}
      <Form.Item label={action === 'revoke' ? '本次撤销' : action === 'replace_roles' ? '替换后的完整角色列表' : user ? '选择授予的角色' : '选择继承的角色'}><RolePicker key={action} connectionId={target.connectionId} database={target.database} databases={databases} value={draft.roles} onChange={roles => update({ roles })} choices={action === 'revoke' ? before?.roles : undefined} disabled={disabled} /></Form.Item>
    </>}
    {!user && ['create', 'privileges'].includes(action) && <PrivilegeEditor value={draft.privileges} onChange={privileges => update({ privileges })} database={target.database} databases={databases} disabled={disabled} />}
    {user && ['create', 'attributes'].includes(action) && <Form.Item label="备注（可选）"><Input.TextArea aria-label="账号备注" placeholder="例如：订单服务只读账号" rows={2} value={draft.note} onChange={e => update({ note: e.target.value })} /></Form.Item>}
    {['create', 'attributes', 'privileges'].includes(action) && <Collapse defaultActiveKey={action === 'attributes' && !user ? ['advanced'] : []} items={[{ key: 'advanced', label: '高级属性（按需配置）', children: <><Typography.Paragraph type="secondary">{user ? '可配置其他自定义资料、认证方式和认证来源限制；用户名、角色和密码由各自操作管理。' : '可配置认证来源限制；直接权限和继承角色由各自操作管理。'}</Typography.Paragraph><JsonEditor label="高级属性 JSON" value={draft.extra} onChange={extra => update({ extra })} readOnly={disabled} /></> }]} />}
  </Form>;
}
