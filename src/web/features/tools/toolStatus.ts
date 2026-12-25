import type { QueryExportScope } from '../../../shared/contracts';

export function exportScopeLabel(scope: QueryExportScope) {
  return [
    scope.range === 'all' ? '全部匹配结果' : '保留原查询范围',
    scope.filtered ? '已筛选' : '无筛选条件',
    scope.field_count === null ? '全部字段' : scope.field_count + ' 个字段',
    '跳过 ' + scope.skip + ' 条',
    scope.limit ? '上限 ' + scope.limit + ' 条' : '无上限',
  ].join(' · ');
}

export interface ToolInfo {
  name: string;
  available: boolean;
  version: string;
  installed_version?: string;
  unavailable_reason?: string;
}

type Indicator = { tone: 'success' | 'error' | 'warning' | 'checking' | 'empty'; label: string };

export function toolStatusSummary(tools: ToolInfo[], checking: boolean, error: string): Indicator {
  if (checking) return { tone: 'checking', label: '正在检测' };
  if (error) return { tone: 'error', label: '检测失败' };
  if (!tools.length) return { tone: 'empty', label: '暂无检测结果' };
  const available = tools.filter(tool => tool.available === true).length;
  return {
    tone: !available ? 'error' : available === tools.length ? 'success' : 'warning',
    label: `${available} / ${tools.length} 可用`,
  };
}

export function toolVersion(tool: ToolInfo) {
  const label = tool.installed_version || '未检测到';
  if (tool.available !== true) {
    return { label, tone: 'error', description: tool.unavailable_reason || '未取得工具状态。' };
  }
  if (tool.installed_version !== tool.version) {
    return { label, tone: 'warning', description: '当前版本与测试基线不同。' };
  }
  return { label, tone: 'normal', description: '版本与测试基线一致。' };
}
