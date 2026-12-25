import { Button, Empty, Tag } from 'antd';
import type { PendingEditSummary } from '../../../shared/pending-edits';
import './pending-edits.css';
export default function PendingEditsList({ items, onReview, disabled = false }: { items: PendingEditSummary[]; onReview: (id: string) => void; disabled?: boolean }) {
  if (!items.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有待处理编辑"/>;
  return <ul className="pending-edits-list">{items.map(item => <li key={item.id}>
    <div><strong>{item.pageLabel} · {item.label}</strong><div className="pending-edit-target">{[item.connectionName, [item.database, item.collection].filter(Boolean).join('.')].filter(Boolean).join(' · ')}</div>
      {item.status === 'review' && <Tag color="orange">执行结果待核对</Tag>}
    </div><Button size="small" disabled={disabled} onClick={() => onReview(item.id)} aria-label={'查看 ' + item.pageLabel + ' ' + item.label}>查看</Button>
  </li>)}</ul>;
}
