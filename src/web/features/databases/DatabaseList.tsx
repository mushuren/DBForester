import { SearchOutlined } from '@ant-design/icons';
import { Button, Card, Empty, Grid, Input, Pagination, Select, Space, Table, Tag, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import { useLayoutEffect, useMemo, useReducer } from 'react';
import { reads } from '../../shared/api/queries';
import type { Database } from '../../shared/types';
import { usePageLeave } from '../../shared/workspace/activity';
import { databaseRows, DatabaseStatsQueue, formatMetric, type DatabaseView, type Metric } from './databaseMetrics';
import { useDatabaseView } from './DatabaseView';
import './databases.css';

const metrics: [Metric, string][] = [
  ['collections', '集合数量'], ['objects', '文档数量'], ['storageSize', '数据存储占用'], ['indexSize', '索引占用'],
];
const sizes = [15, 30, 50, 100, 0].map(value => ({ value, label: value ? value + ' 条 / 页' : '显示全部' }));
const sortFields: [DatabaseView['sort'], string][] = [['name', '数据库名称'], ...metrics];
const widths = { collections: 108, objects: 134, storageSize: 136, indexSize: 110 };

type Props = {
  connectionId: string;
  database: string;
  databases: Database[];
  statsRestriction?: string;
  loading: boolean;
  refreshing: boolean;
  onOpen: (name: string) => void;
};

export default function DatabaseList({ connectionId, database, databases, loading, refreshing, statsRestriction, onOpen }: Props) {
  const { view, update, statsScope } = useDatabaseView();
  const compact = Grid.useBreakpoint().md === false;
  const queue = useMemo(() => new DatabaseStatsQueue(reads, statsScope, connectionId, databases, statsRestriction),
    [statsScope, connectionId, databases, statsRestriction]);
  const [revision, redraw] = useReducer(n => n + 1, 0);
  const complete = queue.results.size === databases.length;
  // The order stays stable while numbers are arriving. Sort globally before slicing a page.
  const sortedRevision = complete ? revision : -1;
  const { rows, page, visible } = useMemo(() => databaseRows(databases, view, queue.results), [databases, view, queue, sortedRevision]);
  useLayoutEffect(() => { queue.prioritize(visible); }, [queue, visible]);
  usePageLeave(() => queue.stop());
  useLayoutEffect(() => {
    if (refreshing || loading) return;
    let frame = 0;
    queue.start(() => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; redraw(); });
    });
    return () => { cancelAnimationFrame(frame); queue.stop(); };
  }, [queue, refreshing, loading]);

  function metric(name: string, key: Metric) {
    const result = queue.results.get(name);
    if (result?.error) return key === 'collections' && <Space wrap>
      <Typography.Text type="secondary">{result.error}</Typography.Text>
      {!result.restricted && <Button size="small" aria-label={'重试 ' + name + ' 的统计'} onClick={() => queue.retry(name)}>重试</Button>}
    </Space>;
    return result ? formatMetric(key, result.values?.[key]) : <span className="database-pending">…</span>;
  }
  function renderName(name: string) {
    const link = <div className="database-name">
      <Button type="link" onClick={() => onOpen(name)}>{name}</Button>
      {name === database && <Tag color="green">当前</Tag>}
    </div>;
    if (!compact) return link;
    return <>{link}{queue.results.get(name)?.error ? metric(name, 'collections') :
      <dl className="database-metrics">{metrics.map(([key, title]) =>
        <div key={key}><dt>{title}</dt><dd>{metric(name, key)}</dd></div>)}</dl>}</>;
  }
  const columns: TableColumnsType<Database> = [{
    title: '数据库名称', key: 'name', sorter: true, sortOrder: view.sort === 'name' ? view.order : null,
    render: (_, { name }) => renderName(name),
  }];
  if (!compact) for (const [key, title] of metrics) {
    columns.push({
      key, title, align: 'right', width: widths[key],
      sorter: complete, sortOrder: complete && view.sort === key ? view.order : null,
      onCell: ({ name }) => queue.results.get(name)?.error ? { colSpan: key === 'collections' ? metrics.length : 0 } : {},
      render: (_, { name }) => metric(name, key),
    });
  }
  const virtual = visible.length > 100;
  const x = compact ? 240 : 660;
  return <Card className="database-list">
    <div className="database-toolbar">
      <Input aria-label="搜索数据库名称" placeholder="搜索数据库名称" allowClear prefix={<SearchOutlined />}
        value={view.search} onChange={event => update({ search: event.target.value, page: 1 })} />
      <span>{view.search && '匹配 ' + rows.length + ' 个 / '}共 {databases.length} 个数据库</span>
      {!complete && !refreshing && <Typography.Text type="secondary" role="status">统计中 {queue.results.size} / {databases.length}</Typography.Text>}
      {compact && <Select className="database-sort" aria-label="数据库排序" value={view.sort + view.order}
        options={sortFields.flatMap(([sort, title]) => (['ascend', 'descend'] as const).map(order => ({
          value: sort + order, label: title + (order === 'ascend' ? '升序' : '降序'),
          sort, order, disabled: !complete && sort !== 'name',
        })))}
        onChange={(_, option) => {
          if (option && !Array.isArray(option)) update({ sort: option.sort, order: option.order, page: 1 });
        }}/>}
      <Select aria-label="每页数据库数量" value={view.pageSize} options={sizes}
        onChange={pageSize => update({ pageSize, page: 1 })} />
    </div>
    <Table<Database> rowKey="name" size="middle" columns={columns} loading={loading}
      dataSource={visible} pagination={false} virtual={virtual} showHeader={!compact} scroll={virtual ? { x, y: 560 } : { x }}
      sortDirections={['ascend', 'descend', 'ascend']} onChange={(_, __, sort) => {
        if (!Array.isArray(sort) && sort.columnKey && sort.order) {
          update({ sort: sort.columnKey as DatabaseView['sort'], order: sort.order, page: 1 });
        }
      }}
      locale={{ emptyText: loading ? null : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={view.search ? '没有匹配的数据库' : '当前连接没有可见的数据库'} /> }}
    />
    {!!view.pageSize && rows.length > view.pageSize && <Pagination current={page} total={rows.length}
      pageSize={view.pageSize} showSizeChanger={false} responsive onChange={page => update({ page })} />}
  </Card>;
}
