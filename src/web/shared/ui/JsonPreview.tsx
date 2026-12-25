import { Pagination } from 'antd';
import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useVisibleValue } from '../workspace/activity';
import { JsonSurface } from './JsonSurface';
import { createJsonHighlighter, previewChunk, previewLimit, previewRange, textBoundary } from './jsonSyntax';

type Format = 'json' | 'overview' | 'text';
interface TextProps {
  value: string;
  start?: number;
  end?: number;
  highlight?: ReturnType<typeof createJsonHighlighter>;
}

/** Use text nodes throughout, including strings containing markup and escape sequences. */
export const JsonText = memo(function JsonText({ value, start = 0, end = value.length, highlight }: TextProps) {
  try {
    const runs = (highlight ?? createJsonHighlighter(value))(start, end);
    if (runs.length) return <span className="json-syntax">{runs.map((run, i) => run.kind === 'punctuation'
      ? run.text : <span key={i} data-json-token={run.kind}>{run.text}</span>)}</span>;
  } catch {
    // A display failure must never hide the source of a command or document.
  }
  return <>{value.slice(start, end)}</>;
});

/** Very large metadata and query snippets need the same bounds as full previews. */
export function JsonSnippet({ label, value, as: Tag = 'code', className }: {
  label: string; value: string; as?: 'pre' | 'code'; className?: string;
}) {
  if (value.length > previewLimit) return <JsonPreview label={label} value={value}/>;
  return <Tag className={className}><JsonText value={value}/></Tag>;
}

/** Keep the original for copying, but only tokenize the current segment of an open preview. */
export const JsonPreview = memo(function JsonPreview(props: { value: string | (() => string); label: string; format?: Format }) {
  const { value: source, label, format = 'json' } = useVisibleValue(props);
  const [visible, setVisible] = useState(false);
  const value = useMemo(() => {
    if (!visible) return '';
    return typeof source === 'function' ? source() : source;
  }, [visible, source]);
  const [cursor, setCursor] = useState<{ source: string; page: number }>();
  const page = cursor?.source === value ? cursor.page : 1;
  const [start, end] = previewRange(value, page);
  // The compact surface shows eight lines. Don't create thousands of spans below the clip.
  const compactEnd = Math.min(end, textBoundary(value, start + 4096));
  const pre = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    const details = pre.current?.closest('details');
    if (!details) { setVisible(true); return; }
    const sync = () => setVisible(details.open);
    sync();
    details.addEventListener('toggle', sync);
    return () => details.removeEventListener('toggle', sync);
  }, []);
  const highlight = useMemo(() => format === 'text' ? undefined : createJsonHighlighter(value, format), [value, format]);
  return <JsonSurface value={value} label={label} readOnly nativeScroll
    actions={value.length > previewLimit && <Pagination simple size="small" aria-label="预览分段" showSizeChanger={false}
      pageSize={previewChunk} total={value.length} current={page} onChange={next => setCursor({ source: value, page: next })}/>} >
    {({ expanded }) => <pre key={page} ref={pre} className="json-preview-text" tabIndex={expanded ? 0 : undefined}>
      {visible && (highlight ? <>
        <JsonText value={value} highlight={highlight} start={start} end={expanded ? end : compactEnd}/>
        {!expanded && value.slice(compactEnd, end)}
      </> : value.slice(start, end))}
    </pre>}
  </JsonSurface>;
});
