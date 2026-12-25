import { createContext, useContext } from 'react';
import { Button, Form, Popover, Select, Space, Tag, Typography } from 'antd';
import { groupLabel, groupName, groupSelector, linkedGroups, type GroupChoices, type GroupIndex, type PrincipalGroup } from './principalGroups';
import { roleRef, type RoleGroup } from '../../../shared/role-groups';
import type { PrincipalRecord, RoleRef } from './principalModel';

export const GroupCatalogContext = createContext<{ groups: GroupIndex; db: string; unavailable?: string; setDb: (db: string) => void }>({ groups: new Map(), db: 'admin', setDb: () => {} });
export const GroupOpenContext = createContext<((group: PrincipalGroup) => void) | undefined>(undefined);
export function useGroupCatalog() { return useContext(GroupCatalogContext); }

export function GroupTags({ row, compact = false }: { row: PrincipalRecord; compact?: boolean }) {
  const { groups, db, unavailable } = useGroupCatalog(), open = useContext(GroupOpenContext);
  if (unavailable) return <Typography.Text type="secondary" title={unavailable}>未核对</Typography.Text>;
  const linked = linkedGroups(row, groups);
  if (!linked.length) return <Typography.Text type="secondary" title={db + ' 库无直接分组授权'}>本库未分组</Typography.Text>;
  const tag = (group: PrincipalGroup) => <Tag key={groupSelector(group)} color="cyan" className="principal-purpose-tag">
      {open ? <Button type="link" size="small" title={groupLabel(group)} onClick={() => open(group)}>{groupName(group)}</Button>
        : <span title={groupLabel(group)}>{groupName(group)}</span>}
    </Tag>;
  return <Space className={compact ? 'principal-group-tags' : undefined} size={[4, 4]} wrap={!compact}>
    {compact ? tag(linked[0]) : linked.map(tag)}
    {compact && linked.length > 1 && <Popover trigger="click" title={'直接分组（' + linked.length + '）'}
      content={<div className="principal-role-list"><Space wrap>{linked.map(tag)}</Space></div>}>
      <Button size="small" className="principal-role-more" aria-label="查看所有用途分组">+{linked.length - 1}</Button>
    </Popover>}
  </Space>;
}

export function GroupSelect({ label, value, onChange, placeholder, disabled }: {
  label: string; value: RoleRef[]; onChange: (next: RoleRef[]) => void; placeholder?: string; disabled?: boolean;
}) {
  const { groups, unavailable } = useGroupCatalog();
  // Selections from other databases keep their full identity when switching views.
  const options = new Map<string, RoleRef | RoleGroup>();
  for (const ref of [...value, ...groups.values()]) options.set(groupSelector(ref), ref);
  return <Select aria-label={label} mode="multiple" showSearch optionFilterProp="label"
    value={value.map(groupSelector)} disabled={disabled || !!unavailable} placeholder={placeholder}
    onChange={keys => onChange(keys.map(key => roleRef(options.get(key)!)))}
    options={[...options].map(([key, group]) => ({
      value: key, label: groupLabel(group), disabled: 'permissions_complete' in group && !group.permissions_complete,
    }))} />;
}

export function GroupChangeSelect({ action, choices, value, accountCount, onChange, status, busy }: {
  action: '加入' | '移出'; choices?: GroupChoices; value: RoleRef[]; accountCount: number;
  onChange: (next: RoleRef[]) => void; status?: string; busy: boolean;
}) {
  const { groups } = useGroupCatalog();
  const options = status ? [] : (choices?.options ?? []).map(({ group, count }) => {
    const name = groupLabel(group);
    const impact = accountCount > 1 ? '可' + action + ' ' + count + ' 人' : '';
    return { value: groupSelector(group), label: impact ? name + ' · ' + impact : name, name, impact };
  });
  const empty = status || choices?.empty;
  const selected = new Map(value.map(role => [groupSelector(role), role]));
  return <Form.Item label={action + '分组' + (status || !accountCount ? '' : '（' + options.length + '）')}
    extra={!status && !options.length && value.length && accountCount ? empty : undefined}>
    <Select aria-label={action + '用途分组'} mode="multiple" labelInValue optionFilterProp="name"
      showSearch={!!options.length} open={options.length ? undefined : false}
      disabled={busy || (!options.length && !value.length)}
      placeholder={options.length ? '选择要' + action + '的分组' : empty}
      notFoundContent="未找到匹配的分组"
      value={[...selected].map(([key, role]) => ({ value: key, label: groupLabel(groups.get(key) ?? role) }))}
      options={options}
      optionRender={({ data }) => <div className="group-change-option">
        <span>{data.name}</span>{data.impact && <span>{data.impact}</span>}
      </div>}
      onChange={items => onChange(items.map(({ value: key }) => roleRef(selected.get(key) ?? groups.get(key)!)))} />
  </Form.Item>;
}
