import { Alert, Tag } from 'antd';
import { useMemo, useState } from 'react';
import type { JsonObject } from '../../shared/types';
import { JsonPreview, JsonText } from '../../shared/ui/JsonPreview';
import { previewLimit, textBoundary } from '../../shared/ui/jsonSyntax';
import { documentDiff } from './documentDiff';

const columns=['打开时的原文','数据库当前内容','我的草稿'];
function preview(value:unknown) {
  if (value===undefined) return '（缺失）';
  const text=JSON.stringify(value);
  const end = textBoundary(text, 300);
  return <><JsonText value={text} end={end}/>{text.length>end && '…'}</>;
}

function FullDocument({label, value}:{label:string; value:JsonObject}) {
  const text = useMemo(() => JSON.stringify(value, null, 2), [value]);
  return text.length > previewLimit ? <JsonPreview label={label} value={text}/>
    : <div><strong>{label}</strong><pre><JsonText value={text}/></pre></div>;
}

export function DocumentConflict({original,latest,draft}:{
  original:JsonObject; latest:JsonObject; draft:JsonObject;
}) {
  const {rows,truncated}=useMemo(()=>documentDiff(original,latest,draft),[original,latest,draft]);
  const [expanded,setExpanded]=useState(false);
  return <section className="dq-conflict" aria-label="文档冲突">
    <Alert type="warning" showIcon message="文档已被修改，草稿尚未保存"
      description="覆盖会用整篇草稿替换数据库当前内容，包括撤销他人新增或修改的字段。"/>
    {rows.length>0 && <div className="dq-diff-table"><table>
      <thead><tr><th>字段</th>{columns.map(label=><th key={label}>{label}</th>)}</tr></thead>
      <tbody>{rows.map(row=><tr key={row.path}>
        <th scope="row">{row.path}</th>
        {row.values.map((value,i)=><td key={columns[i]}>
          {row.changes[i] && <Tag color={row.changes[i]==='删除'?'red':'blue'}>{row.changes[i]}</Tag>}
          <code>{preview(value)}</code>
        </td>)}
      </tr>)}</tbody>
    </table></div>}
    {truncated && <p>仅列出前 200 处差异，请展开完整文档核对。</p>}
    {!rows.length && <p>未发现字段值差异，请核对字段顺序、类型和目标。</p>}
    <details onToggle={event=>setExpanded(event.currentTarget.open)}><summary>查看三份完整文档</summary>
      {expanded && <div className="dq-diff-full">
        {[original,latest,draft].map((value,i)=><FullDocument key={columns[i]} label={columns[i]} value={value}/>)}
      </div>}
    </details>
  </section>;
}
