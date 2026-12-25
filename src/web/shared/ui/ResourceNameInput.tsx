import { AutoComplete, Input } from 'antd';
import { LoadingOutlined } from '@ant-design/icons';
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { nameSuggestions } from './resourceNames';

type Props = {
  id?: string; label?: string; value: string; names: string[];
  onCommit: (value: string) => void; onEdit?: () => void;
  allowEmpty?: boolean; allowClear?: boolean; disabled?: boolean; loading?: boolean; placeholder?: string;
};

/** Typing is local; only an explicit choice or a finished edit changes the target. */
export default function ResourceNameInput({ id, label, value, names, onCommit, onEdit, allowEmpty = true, allowClear = false, disabled, loading, placeholder }: Props) {
  const [draft, setDraft] = useState(value), [open, setOpen] = useState(false);
  const pending = useRef(value), composing = useRef(false), navigating = useRef(false);
  useLayoutEffect(() => { pending.current = value; setDraft(value); navigating.current = false; }, [value]);
  function edit(next: string) {
    pending.current = next; setDraft(next); navigating.current = false; onEdit?.();
  }
  function commit(next = pending.current) {
    if (disabled) return;
    const applied = next === '' && !allowEmpty ? value : next;
    pending.current = applied; navigating.current = false;
    // Blur precedes a neighbouring button's click. Flush the new target first so
    // that the click can never execute a handler holding the previous target.
    flushSync(() => { setDraft(applied); setOpen(false); onEdit?.(); if (applied !== value) onCommit(applied); });
  }
  function keyDown(event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) {
      event.stopPropagation(); return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') navigating.current = open && nameSuggestions(names, draft).length > 0;
    if (event.key === 'Enter' && !navigating.current) {
      event.preventDefault(); event.stopPropagation(); commit();
    } else if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation();
      pending.current = value; setDraft(value); setOpen(false); navigating.current = false;
    } else if (event.key === 'Tab') {
      // Moving focus commits the typed draft, not a merely highlighted suggestion.
      event.stopPropagation();
    }
  }
  return <AutoComplete id={id} aria-label={label} className="resource-name-input"
    value={draft} options={nameSuggestions(names, draft)} filterOption={false}
    optionRender={option => <span style={{ whiteSpace: 'pre-wrap' }}>{option.label}</span>}
    defaultActiveFirstOption={false} open={open && !disabled} onOpenChange={next => { setOpen(next); if (!next) navigating.current = false; }}
    onFocus={() => { setOpen(true); onEdit?.(); }} onChange={edit} onSelect={next => commit(next)}
    onBlur={() => commit()} onInputKeyDown={keyDown}
    allowClear={allowClear} onClear={() => commit('')} disabled={disabled} style={{ width: '100%' }}>
    {/* Keep the affix wrapper mounted so loading changes cannot replace the focused input. */}
    <Input onCompositionStartCapture={() => { composing.current = true; onEdit?.(); }} onCompositionEndCapture={() => { composing.current = false; }} aria-label={label} placeholder={placeholder} suffix={<span>{loading ? <LoadingOutlined aria-label="加载候选中" /> : null}</span>} />
  </AutoComplete>;
}
