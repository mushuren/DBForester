import { memo } from 'react';
import { Button, Typography } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import ResourceNameInput from '../shared/ui/ResourceNameInput';
import type { Collection, Database } from '../shared/types';

/** Menu selection never changes resource controls or their option lists. */
export default memo(function ResourceToolbar({database,collection,databases,collections,limited,loadingDatabases,loadingCollections,refreshing,error,selectDatabase,selectCollection,refresh,onEdit}:{
  database:string;collection:string;databases:Database[];collections:Collection[];limited?:boolean;
  loadingDatabases:boolean;loadingCollections:boolean;refreshing:boolean;error:string;
  onEdit:()=>void;selectDatabase:(value:string)=>void;selectCollection:(value:string)=>void;refresh:()=>void;
}) {
  return <div className="resource-toolbar"><div className="resource-controls">
    <div className="resource-field"><label htmlFor="resource-database">数据库</label><ResourceNameInput id="resource-database" value={database} onCommit={selectDatabase} onEdit={onEdit} allowEmpty={false} loading={loadingDatabases} names={databases.map(d=>d.name)} placeholder="选择或输入数据库名称"/></div>
    <div className="resource-field"><label htmlFor="resource-collection">集合</label><ResourceNameInput key={database} id="resource-collection" allowClear value={collection} onCommit={selectCollection} onEdit={onEdit} loading={loadingCollections} placeholder="选择或输入集合名称" names={collections.map(c=>c.name)}/></div>
    <Button className="resource-refresh" type="text" aria-label="刷新数据库与集合" icon={<ReloadOutlined/>} onClick={refresh}/></div>
    {limited&&<Typography.Text type="warning">仅列出前 10,000 项，可在资源中按库查找。</Typography.Text>}
    {refreshing&&<Typography.Text type="secondary" role="status">刷新中…</Typography.Text>}
    {error&&<Typography.Text type="danger" className="toolbar-error">{error}</Typography.Text>}
  </div>;
});
