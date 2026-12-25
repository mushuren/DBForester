import { CheckCircleFilled, CloseCircleFilled, ExclamationCircleFilled, LoadingOutlined, MinusCircleOutlined } from '@ant-design/icons';
import type { Feedback } from '../../shared/api/feedback';
import { FailureAlert } from '../../shared/ui/FailureAlert';
import { Card, Table, Tag, Typography } from 'antd';
import { toolStatusSummary, toolVersion, type ToolInfo } from './toolStatus';

const icons = {
  success: CheckCircleFilled,
  error: CloseCircleFilled,
  warning: ExclamationCircleFilled,
  checking: LoadingOutlined,
  empty: MinusCircleOutlined,
};

function Indicator({ tone, label }: { tone: keyof typeof icons; label: string }) {
  const Icon = icons[tone];
  return <Tag data-tone={tone} icon={<Icon aria-hidden />}>{label}</Tag>;
}

export default function ToolStatusPanel({ tools, checking, error, feedback, refresh }: {
  tools: ToolInfo[]; checking: boolean; error: string; feedback?:Feedback; refresh?:React.ReactNode;
}) {
  const summary = toolStatusSummary(tools, checking, error);
  const failed = !checking && !!error;
  const rows = tools.map(tool => ({ ...tool, actual: toolVersion(tool) }));
  return <details className="tool-status">
    <summary>工具状态 · <span aria-live="polite"><Indicator {...summary} /></span></summary>
    <Card title="工具状态" className="section-card">
      <Typography.Paragraph>
        <a href="https://www.mongodb.com/docs/database-tools/" target="_blank" rel="noreferrer">MongoDB Database Tools 官方说明</a>
      </Typography.Paragraph>
      {failed && <FailureAlert title="工具状态检测失败" error={error} feedback={feedback} action={refresh}>
        {rows.length>0 && <div>下表显示上次检测结果。</div>}
      </FailureAlert>}
      <Table size="small" rowKey="name" pagination={false} loading={checking} dataSource={rows} scroll={{ x: 740 }}
        locale={{ emptyText: checking ? '正在检测' : '暂无检测结果' }}
        columns={[
          { title: '工具', dataIndex: 'name', render: value => <Typography.Text code>{value}</Typography.Text> },
          { title: '状态', render: (_, row) => row.available === true
            ? <Indicator tone="success" label="可用" /> : <Indicator tone="error" label="不可用" /> },
          { title: '实际版本', render: (_, { actual }) => actual.tone === 'warning'
            ? <Indicator tone="warning" label={actual.label} />
            : <span data-tone={actual.tone}>{actual.label}</span> },
          { title: '测试基线', dataIndex: 'version', render: value => value || '—' },
          { title: '说明', className: 'tool-status-note', render: (_, { actual }) => actual.description },
        ]} />
    </Card>
  </details>;
}
