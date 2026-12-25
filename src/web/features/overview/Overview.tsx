import { ReadFailure } from '../../shared/ui/FailureAlert';
import { AccessSummary } from '../../shared/ui/AccessSummary';
import { usePermissions } from '../../shared/workspace/usePermissions';
import { topologyLabel } from '../../shared/workspace/permissionModel';
import { Alert, Button, Card, Col, Descriptions, Row, Statistic } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { connectionPath, pretty } from '../../shared/api/api';
import { scalarText } from '../../shared/api/json';
import { JsonPreview, PageHeading } from '../../shared/ui/components';
import { useRemote } from '../../shared/workspace/useRemote';
import type { JsonObject,Workspace } from '../../shared/types';
const metric=(value:unknown,suffix='')=>value===undefined?'—':scalarText(value)+suffix;
export default function Overview({connection,database,collection}:Workspace) {
 const query=useRemote<Record<string,unknown>>(connectionPath(connection.id)+'/overview');
 const access=usePermissions(connection,database,collection);
 const capabilities=access.context.deployment;
 const build=query.data?.buildInfo as JsonObject|undefined,hello=query.data?.hello as JsonObject|undefined,status=query.data?.serverStatus as JsonObject|undefined;
 const connections=status?.connections as JsonObject|undefined, memory=status?.mem as JsonObject|undefined;
 const version=String(build?.version||capabilities?.version||'—');
 const topology=capabilities?.shard?'直连分片成员':topologyLabel(capabilities?.topology || (hello?.msg==='isdbgrid'?'sharded':hello?.setName?'replica_set':hello?.ok?'standalone':undefined));
 return <><PageHeading refreshing={query.refreshing||access.loading} title={connection.name} extra={<Button icon={<ReloadOutlined/>} onClick={()=>{query.reload();void access.refresh();}}>刷新</Button>}/>
 <ReadFailure query={query} title="运行摘要加载失败"/><Row gutter={[16,16]} className="equal-card-row overview-summary">
  <Col xs={24} md={8}><Card title="MongoDB 版本" loading={query.loading}><Statistic value={version}/></Card></Col>
  <Col xs={24} md={8}><Card title="部署拓扑" loading={access.loading&&!hello}><Statistic value={topology}/></Card></Col>
  <Col xs={24} md={8}><Card title="访问权限"><AccessSummary access={access}/></Card></Col>
 </Row>
 <Card title="运行摘要" loading={query.loading} className="section-card">
 {!!status?.unavailable&&<Alert type="info" message={String(status.reason||'当前账号无法读取运行指标')}/>}
 <Descriptions column={{xs:1,sm:2,lg:3}} items={[
  {key:'host',label:'节点',children:metric(status?.host||hello?.me)},
  {key:'primary',label:'主节点',children:metric(hello?.primary)},
  {key:'uptime',label:'运行时间',children:metric(status?.uptime,' 秒')},
  {key:'active',label:'活动连接',children:metric(connections?.active)},
  {key:'connections',label:'当前连接数',children:metric(connections?.current)},
  {key:'memory',label:'驻留内存',children:metric(memory?.resident,' MiB')},
 ]}/>
 </Card>
 <details className="section-card"><summary>查看原始实例状态</summary><Card><JsonPreview label="实例状态" format="overview" value={()=>pretty(query.data||{})}/></Card></details>
 <details className="section-card"><summary>查看功能能力检测</summary><Card><JsonPreview label="功能能力检测" value={()=>pretty(capabilities||{})}/></Card></details></>;
}
