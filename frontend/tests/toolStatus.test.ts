import assert from 'node:assert/strict';
import test from 'node:test';
import { toolStatusSummary, toolVersion, type ToolInfo } from '../../src/web/features/tools/toolStatus.ts';

const ready: ToolInfo = { name: 'mongodump', version: '100.20.1', installed_version: '100.20.1', available: true };
const missing: ToolInfo = { name: 'mongoimport', version: '100.20.1', available: false };
const different = { ...ready, installed_version: '100.19.0' };

test('summary counts usable tools including those outside the tested baseline', () => {
  assert.deepEqual(toolStatusSummary([ready, different], false, ''), { tone: 'success', label: '2 / 2 可用' });
  assert.deepEqual(toolStatusSummary([ready, different, missing], false, ''), { tone: 'warning', label: '2 / 3 可用' });
  assert.deepEqual(toolStatusSummary([missing], false, ''), { tone: 'error', label: '0 / 1 可用' });
});

test('pending, failed and empty results never present a misleading availability count', () => {
  for (const tools of [[], [ready], [missing]]) {
    assert.deepEqual(toolStatusSummary(tools, true, '上次失败'), { tone: 'checking', label: '正在检测' });
    assert.deepEqual(toolStatusSummary(tools, false, '请求失败'), { tone: 'error', label: '检测失败' });
  }
  assert.deepEqual(toolStatusSummary([], false, ''), { tone: 'empty', label: '暂无检测结果' });
});

test('version differences and missing executables retain their distinct explanations', () => {
  assert.deepEqual(toolVersion(ready), { label: '100.20.1', tone: 'normal', description: '版本与测试基线一致。' });
  assert.deepEqual(toolVersion(different), { label: '100.19.0', tone: 'warning', description: '当前版本与测试基线不同。' });
  for (const reason of ['未找到可执行工具，请检查工具目录或 PATH。', '工具版本检测超时。', '工具版本无法识别。']) {
    assert.deepEqual(toolVersion({ ...missing, unavailable_reason: reason }), { label: '未检测到', tone: 'error', description: reason });
  }
});
