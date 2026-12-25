import { createContext, useContext, useSyncExternalStore } from 'react';
import { Alert, AutoComplete, Button, Space, Typography } from 'antd';
import { ConnectionContexts } from './connectionContexts';
export const ConnectionContextsContext = createContext<ConnectionContexts | null>(null);
const subscribe = () => () => {};
const snapshot = () => 0;
export function useConnectionContexts() {
  const manager = useContext(ConnectionContextsContext);
  useSyncExternalStore(manager?.subscribe ?? subscribe, manager?.snapshot ?? snapshot);
  return manager;
}
export const contextKindLabels: Record<string, string> = { session: '会话', transaction: '事务', change_stream: '订阅', cursor: '游标' };
export function ContextSelector({value,onChange}:{value:string;onChange:(id:string)=>void}) {
  const manager = useConnectionContexts();
  const context = manager?.contexts.find(c => c.id === value);
  return <div className="context-selector"><AutoComplete aria-label="执行上下文" placeholder="选择会话或粘贴上下文 ID"
    value={value} onChange={onChange} allowClear className="control-input"
    options={manager?.contexts.map(c=>({value:c.id,label:contextKindLabels[c.kind]+' · '+c.origin_database+' · '+c.id.slice(0,8),disabled:c.state==='expired'}))}/>
    {context&&<Typography.Text type={context.state==='active'?'secondary':'warning'}>来源：{context.origin_database}{context.collection?'.'+context.collection:''} · {context.state==='expired'?'已结束或过期':context.state==='unknown'?'状态待核对':'可跨页使用'}</Typography.Text>}
  </div>;
}
export function ContextNotice({navigate}:{navigate:()=>void}) {
  const manager = useConnectionContexts();
  if (!manager?.contexts.length && !manager?.busy) return null;
  const live = manager?.contexts.filter(c=>c.state!=='expired') ?? [];
  return <Alert className="context-notice" type={live.some(c=>c.state==='unknown')?'warning':'info'} showIcon
    message={<Space wrap><span>{live.length} 个活动上下文{manager?.busy?' · 操作处理中':''}</span>
    <Button size="small" onClick={navigate}>管理会话与订阅</Button></Space>}/>;
}
