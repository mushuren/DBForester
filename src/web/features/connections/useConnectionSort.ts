import { packageName } from '../../../shared/brand';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { DragEvent, KeyboardEvent } from 'react';
import { connectionDropIndex, moveConnection } from './connectionOrder';

interface Item { id: string; name: string }
interface Drag {
  id: string; name: string; ids: string[]; revision: string;
  mode: 'mouse' | 'keyboard'; target: number; over: boolean;
}
interface Options {
  items: Item[]; revision: string; disabled: boolean;
  onCommit: (ids: string[]) => Promise<void>;
}

export function useConnectionSort(options: Options) {
  const root = useRef<HTMLDivElement>(null), session = useRef<Drag | null>(null);
  const latest = useRef(options); latest.current = options;
  const point = useRef<{x: number; y: number} | null>(null);
  const focusAfterSave = useRef<string | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const instructionsId = useId();
  const disabled = options.disabled || options.items.length < 2;

  const cancel = useCallback(() => {
    if (session.current) setAnnouncement('已取消排序。');
    session.current = null; point.current = null; setDrag(null);
  }, []);

  const valid = useCallback(() => {
    const active = session.current, current = latest.current;
    return !!active && !current.disabled && active.revision === current.revision;
  }, []);

  const update = useCallback((target: number, over: boolean) => {
    const active = session.current;
    if (!active || (active.target === target && active.over === over)) return;
    session.current = {...active, target, over};
    setDrag(session.current);
    if (active.mode === 'keyboard') setAnnouncement(`${active.name}，目标位置 ${target + 1}，共 ${active.ids.length} 条。按 Enter 保存，Esc 取消。`);
  }, []);

  const locate = useCallback((x: number, y: number) => {
    const active = session.current;
    if (!active || active.mode !== 'mouse') return;
    if (!valid()) { cancel(); return; }
    const row = document.elementFromPoint(x, y)?.closest<HTMLElement>('tr[data-row-key]');
    if (!row || !root.current?.contains(row)) { update(active.target, false); return; }
    const bounds = row.getBoundingClientRect();
    const target = connectionDropIndex(active.ids, active.id, row.dataset.rowKey!, y >= bounds.top + bounds.height / 2);
    update(target, target >= 0);
  }, [cancel, update, valid]);

  function start(id: string, mode: Drag['mode']) {
    if (disabled || session.current) return false;
    const item = options.items.find(item => item.id === id);
    if (!item) return false;
    const ids = options.items.map(item => item.id);
    session.current = {id, name: item.name, ids, revision: options.revision, mode, target: ids.indexOf(id), over: true};
    setDrag(session.current);
    setAnnouncement(`正在移动 ${item.name}。按上下方向键调整位置，Enter 保存，Esc 取消。`);
    return true;
  }

  function commit() {
    const active = session.current;
    if (!active || !valid() || !active.over) { cancel(); return; }
    const ids = moveConnection(active.ids, active.id, active.target);
    session.current = null; point.current = null; setDrag(null);
    if (ids.every((id, index) => id === active.ids[index])) { setAnnouncement('连接顺序未改变。'); return; }
    setAnnouncement('正在保存连接顺序。');
    if (active.mode === 'keyboard') focusAfterSave.current = active.id;
    const settled = () => { if (root.current) setAnnouncement(''); };
    void latest.current.onCommit(ids).then(settled, settled);
  }

  function dragStart(event: DragEvent<HTMLButtonElement>, id: string) {
    if (!start(id, 'mouse')) { event.preventDefault(); return; }
    event.dataTransfer.effectAllowed = 'move';
    // Only our in-page session may be dropped; never transfer credentials or accept external payloads.
    event.dataTransfer.setData(`application/x-${packageName}-connection`, id);
    const row = event.currentTarget.closest('tr');
    if (row) {
      const bounds = row.getBoundingClientRect();
      event.dataTransfer.setDragImage(row, event.clientX - bounds.left, event.clientY - bounds.top);
    }
    point.current = {x: event.clientX, y: event.clientY};
  }

  function keyDown(event: KeyboardEvent<HTMLButtonElement>, id: string) {
    const active = session.current;
    if (!active && event.key === ' ') { event.preventDefault(); start(id, 'keyboard'); return; }
    if (!active || active.mode !== 'keyboard' || active.id !== id) return;
    if (['ArrowUp', 'ArrowDown', 'Enter', 'Escape', ' '].includes(event.key)) event.preventDefault();
    if (event.key === 'Escape') cancel();
    else if (event.key === 'Enter') commit();
    else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      if (!valid()) { cancel(); return; }
      const target = Math.max(0, Math.min(active.ids.length - 1, active.target + (event.key === 'ArrowUp' ? -1 : 1)));
      update(target, true);
      const row = root.current?.querySelectorAll<HTMLElement>('tbody tr[data-row-key]')[target];
      row?.scrollIntoView({block: 'nearest', inline: 'nearest'});
    }
  }

  function dragOver(event: DragEvent<HTMLTableRowElement>) {
    if (session.current?.mode !== 'mouse' || !valid()) return;
    event.preventDefault(); event.dataTransfer.dropEffect = 'move';
    locate(event.clientX, event.clientY);
  }

  useEffect(() => {
    if (session.current && (disabled || session.current.revision !== options.revision)) cancel();
    if (!disabled && focusAfterSave.current) {
      const handle = [...(root.current?.querySelectorAll<HTMLButtonElement>('.connection-drag-handle') || [])]
        .find(element => element.dataset.connectionId === focusAfterSave.current);
      if (document.activeElement === document.body) handle?.focus({preventScroll: true});
      focusAfterSave.current = null;
    }
  }, [disabled, options.revision, cancel]);

  const mouseActive = drag?.mode === 'mouse';
  useEffect(() => {
    if (!mouseActive) return;
    let frame = 0, previous = 0;
    const track = (event: globalThis.DragEvent) => {
      point.current = {x: event.clientX, y: event.clientY};
      locate(event.clientX, event.clientY);
    };
    const scroll = (time: number) => {
      const position = point.current, bounds = root.current?.getBoundingClientRect();
      if (position && bounds && session.current && position.x >= bounds.left && position.x <= bounds.right && position.y >= 0 && position.y <= innerHeight) {
        const speed = bounds.top < 0 && position.y < 48 ? -12 * (1 - position.y / 48)
          : bounds.bottom > innerHeight && position.y > innerHeight - 48 ? 12 * (1 - (innerHeight - position.y) / 48) : 0;
        if (speed) {
          window.scrollBy(0, speed * Math.min(32, time - (previous || time)) / 16);
          locate(position.x, position.y);
        }
      }
      previous = time;
      frame = requestAnimationFrame(scroll);
    };
    document.addEventListener('dragover', track);
    document.addEventListener('dragenter', track);
    document.addEventListener('dragend', cancel);
    // Row drop runs first; this also cleans up a release outside the table.
    document.addEventListener('drop', cancel);
    frame = requestAnimationFrame(scroll);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('dragover', track);
      document.removeEventListener('dragenter', track);
      document.removeEventListener('dragend', cancel);
      document.removeEventListener('drop', cancel);
    };
  }, [mouseActive, cancel, locate]);

  useEffect(() => {
    const hidden = () => { if (document.hidden) cancel(); };
    const escape = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape' && session.current) cancel(); };
    document.addEventListener('visibilitychange', hidden);
    document.addEventListener('keydown', escape, true);
    window.addEventListener('blur', cancel);
    return () => {
      session.current = null; point.current = null;
      document.removeEventListener('visibilitychange', hidden);
      document.removeEventListener('keydown', escape, true);
      window.removeEventListener('blur', cancel);
    };
  }, [cancel]);

  const source = drag ? drag.ids.indexOf(drag.id) : -1;
  const marker = drag?.over && drag.target !== source ? drag.ids[drag.target] : undefined;
  return {
    root, instructionsId, announcement,
    handle: (id: string) => ({
      'data-connection-id': id,
      disabled, draggable: !disabled, 'aria-describedby': instructionsId, 'aria-pressed': drag?.id === id,
      onDragStart: (event: DragEvent<HTMLButtonElement>) => dragStart(event, id),
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => keyDown(event, id),
      onBlur: () => { if (session.current?.mode === 'keyboard') cancel(); },
    }),
    row: (id: string) => ({
      className: [drag?.id === id ? 'connection-dragging' : '', marker === id ? `connection-drop-${drag!.target < source ? 'before' : 'after'}` : ''].filter(Boolean).join(' '),
      onDragEnter: dragOver,
      onDragOver: dragOver,
      onDrop: (event: DragEvent<HTMLTableRowElement>) => {
        if (session.current?.mode !== 'mouse') return;
        event.preventDefault(); locate(event.clientX, event.clientY); commit();
      },
    }),
  };
}
