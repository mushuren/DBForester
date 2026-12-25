import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { registerDesktopLayer } from '../../desktop/layers';
import { Button } from 'antd';
import { CopyOutlined, FullscreenExitOutlined, FullscreenOutlined } from '@ant-design/icons';
import { usePageActive, usePageLeave } from '../workspace/activity';

export interface JsonSurfaceState {
  expanded: boolean;
  scrollEnabled: boolean;
  collapse: () => void;
}

const scrollLocks = new WeakMap<Document, { count: number; overflow: string }>();
function lockPage(document: Document) {
  let lock = scrollLocks.get(document);
  if (!lock) {
    lock = { count: 0, overflow: document.documentElement.style.overflow };
    scrollLocks.set(document, lock);
    document.documentElement.style.overflow = 'hidden';
  }
  lock.count++;
  return () => {
    if (--lock.count === 0) {
      document.documentElement.style.overflow = lock.overflow;
      scrollLocks.delete(document);
    }
  };
}

/** The same DOM subtree becomes modal: Monaco never changes container or model. */
export function JsonSurface({ value, label, readOnly, nativeScroll = false, fill = false, active: enabled = true, children, actions, compact }: {
  actions?: ReactNode;
  compact?: boolean;
  value: string;
  label?: string;
  readOnly: boolean;
  nativeScroll?: boolean;
  fill?: boolean;
  active?: boolean;
  children: (state: JsonSurfaceState) => ReactNode;
}) {
  const pageActive = usePageActive();
  const active = pageActive && enabled;
  const [expanded, setExpanded] = useState(false);
  const [entered, setEntered] = useState(false);
  const [copyStatus, setCopyStatus] = useState('');
  const shell = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const inlineHeight = useRef(0);
  const restoreFocus = useRef(false);
  const tabAt = useRef(-Infinity);
  const titleId = useId();
  const title = label || (readOnly ? 'JSON 结果' : 'JSON 编辑');
  const lines = useMemo(() => value.split('\n').length, [value]);
  const expandedNow = expanded && active;
  useLayoutEffect(()=>{const collapse=()=>setExpanded(false);window.addEventListener('pending-edit-review',collapse);return()=>window.removeEventListener('pending-edit-review',collapse);},[]);
  const scrollEnabled = active && (expandedNow || (!readOnly && entered));
  const leave = useCallback(() => setEntered(false), []);
  const close = useCallback(() => {
    restoreFocus.current = true;
    setEntered(false);
    setExpanded(false);
  }, []);
  usePageLeave(() => {
    restoreFocus.current = false;
    setEntered(false);
    setExpanded(false);
    setCopyStatus('');
  });
  useLayoutEffect(() => {
    if (active) return;
    restoreFocus.current = false;
    setExpanded(false);
    setEntered(false);
    setCopyStatus('');
  }, [active]);
  useLayoutEffect(() => {
    if (!active || readOnly) return;
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Tab') tabAt.current = event.timeStamp;
    };
    const pointer = (event: PointerEvent) => {
      tabAt.current = -Infinity;
      if (!content.current?.contains(event.target as Node)) setEntered(false);
    };
    document.addEventListener('keydown', keyboard, true);
    document.addEventListener('pointerdown', pointer, true);
    return () => {
      document.removeEventListener('keydown', keyboard, true);
      document.removeEventListener('pointerdown', pointer, true);
    };
  }, [active, readOnly]);
  useLayoutEffect(() => {
    if (!expandedNow || !dialog.current) return;
    const element = dialog.current;
    const focused = document.activeElement as HTMLElement | null;
    const position = { x: window.scrollX, y: window.scrollY };
    const release = lockPage(document);
    restoreFocus.current = false;
    element.close();
    element.showModal();
    const releaseDesktopLayer = registerDesktopLayer(element);
    const frame = requestAnimationFrame(() => {
      content.current?.querySelector<HTMLElement>('textarea, [tabindex="0"]')?.focus({ preventScroll: true });
    });
    // Consume Monaco's boundary events before they reach the page or a parent dialog.
    const wheel = (event: WheelEvent) => { if (!nativeScroll) event.preventDefault(); };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => {
      cancelAnimationFrame(frame);
      element.removeEventListener('wheel', wheel);
      releaseDesktopLayer();
      element.close();
      if (element.isConnected) element.open = true;
      release();
      if (restoreFocus.current) requestAnimationFrame(() => {
        if (!element.isConnected || element.closest('[hidden]') || element.matches(':modal')) return;
        focused?.isConnected && focused.focus({ preventScroll: true });
        window.scrollTo(position.x, position.y);
      });
    };
  }, [expandedNow, nativeScroll]);
  async function copy() {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(value);
      else {
        const input = document.createElement('textarea');
        input.value = value;
        input.className = 'json-copy-input';
        const focused = document.activeElement as HTMLElement | null;
        dialog.current!.append(input);
        try {
          input.select();
          if (!document.execCommand('copy')) throw new Error('copy unavailable');
        } finally { input.remove(); focused?.focus({ preventScroll: true }); }
      }
      setCopyStatus('已复制');
    } catch { setCopyStatus('请选中内容后复制'); }
  }
  return <div ref={shell} className={'json-editor-shell' + (fill ? ' json-editor-fill' : '')} style={expandedNow ? { height: inlineHeight.current } : undefined}>
    <dialog ref={dialog} open className="json-editor json-surface" role={expandedNow ? 'dialog' : 'group'}
      aria-modal={expandedNow || undefined} aria-labelledby={titleId}
      data-json-expanded={expandedNow} data-json-scroll={scrollEnabled ? 'content' : 'page'}
      onCancel={event => { event.preventDefault(); close(); }}
      onKeyDown={event => {
        if (!expandedNow) { if (event.key === 'Escape') leave(); return; }
        if (event.key === 'Tab') event.stopPropagation();
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          if (!event.defaultPrevented) { event.preventDefault(); close(); }
        }
      }}>
      <div className="json-surface-header">
        <span id={titleId} className="editor-label">{title}</span>
        <span className="json-surface-actions">
          {actions}
          {expandedNow && <Button size="small" type="text" icon={<CopyOutlined/>} onClick={() => void copy()}>复制全文</Button>}
          <Button size="small" type="text" className="json-expand" icon={expandedNow ? <FullscreenExitOutlined/> : <FullscreenOutlined/>}
            aria-label={expandedNow ? '收起 ' + title : (readOnly ? '展开查看 ' : '展开编辑 ') + title}
            onClick={() => {
              if (expandedNow) close();
              else { inlineHeight.current = shell.current?.getBoundingClientRect().height || 0; setCopyStatus(''); setExpanded(true); }
            }}>{expandedNow ? '收起' : readOnly ? '展开查看' : '展开编辑'}</Button>
        </span>
      </div>
      <div ref={content} className="json-surface-content"
        onPointerDownCapture={() => { if (!readOnly) setEntered(true); }}
        onPointerLeave={leave}
        onFocusCapture={event => { if (!readOnly && event.timeStamp - tabAt.current < 150) setEntered(true); }}
        onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) leave(); }}
        onKeyDownCapture={event => {
          if (!readOnly && !['Escape', 'Tab', 'Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) setEntered(true);
        }}>
        {children({ expanded: expandedNow, scrollEnabled, collapse: close })}
      </div>
      {(!compact || expandedNow) && <div className="json-surface-footer">
        <span>{readOnly ? '只读' : '可编辑'} · {lines} 行</span>
        <span role="status">{copyStatus || (expandedNow ? '' : scrollEnabled ? '框内滚动' : readOnly ? '预览' : '点击编辑')}</span>
      </div>}
    </dialog>
  </div>;
}
