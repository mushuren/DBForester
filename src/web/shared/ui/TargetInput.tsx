import { Checkbox, Input, type InputProps } from 'antd';
import { useAppConfirm } from './overlays';
import { CheckCircleFilled, CloseCircleFilled, InfoCircleOutlined } from '@ant-design/icons';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { matches, responseFor, type Requirement } from '../../../shared/confirmation';
import type { Confirmation } from '../../../shared/contracts';
import { usePageLeave } from '../workspace/activity';
import { feedback } from './confirmationFeedback';
import './confirmation.css';

type Props = {
  rule: Requirement;
  value?: string;
  disabled?: boolean;
  inputProps?: InputProps & { 'data-testid'?: string };
} & ({onChange:(text:string)=>void; onManualChange?:never} | {onChange?:never; onManualChange:NonNullable<InputProps['onChange']>});
export function TargetInput({rule, value, onChange, onManualChange, disabled, inputProps}: Props) {
  const [local, setLocal] = useState(''), [composing, setComposing] = useState(false);
  const id = useId(), inputId = inputProps?.id ?? id;
  if (rule.level !== 'text') return null;
  const current = composing ? local : value ?? local;
  const state = feedback(rule.expected!, current, composing);
  const Icon = state.kind === 'ok' ? CheckCircleFilled : state.kind === 'bad' ? CloseCircleFilled : InfoCircleOutlined;
  return <div className="confirm-target">
    <label htmlFor={inputId}>请输入以下{rule.label}确认操作</label>
    <div><bdi className="confirm-token">{rule.expected}</bdi></div>
    <Input id={inputId} autoComplete="off" spellCheck={false} autoCorrect="off" autoCapitalize="off"
      aria-label={'确认' + rule.label} aria-describedby={id + '-status'} disabled={disabled}
      status={state.kind === 'bad' ? 'error' : undefined} value={current}
      onKeyDown={e => { if(e.key === 'Enter') { e.stopPropagation(); if (!e.nativeEvent.isComposing) e.preventDefault(); } }}
      onCompositionStart={onChange && (() => { setComposing(true); setLocal(current); onChange(''); })}
      onCompositionEnd={onChange && (e => { setComposing(false); setLocal(e.currentTarget.value); onChange(e.currentTarget.value); })}
      onChange={onManualChange ?? (e => { setLocal(e.target.value); if(!composing) onChange(e.target.value); })} {...inputProps}/>
    <div role="status" id={id + '-status'} className={'confirm-feedback ' + state.kind}><Icon/>
      {state.kind === 'ok' ? rule.label + '匹配' : state.message}</div>
  </div>;
}

// Dialogs keep input only for the current request. Inline previews use TargetInput directly.
export function useReview(identity?: string) {
  const confirmDialog = useAppConfirm();
  const pending = useRef<() => void>();
  usePageLeave(() => pending.current?.());
  useEffect(() => () => pending.current?.(), [identity]);
  return function ask(rule: Requirement, content?: ReactNode, consent?: string): Promise<Confirmation | undefined> {
    if (rule.level === 'direct') return Promise.resolve(undefined);
    pending.current?.();
    return new Promise((resolve, reject) => {
      let value = '', scope = false;
      const proof = () => responseFor(rule, value, scope);
      const props = () => ({ danger: !!rule.danger, disabled: !matches(rule, proof()) });
      const cancel = () => { pending.current = undefined; reject(new Error('已取消')); };
      const dialog = confirmDialog({
        title: rule.action, width: consent && rule.fullDelete ? 760 : 620, centered: !!(consent && rule.fullDelete), okText: rule.action, cancelText: '取消',
        autoFocusButton: 'cancel', okButtonProps: props(),
        content: <div className="confirm-content" style={consent && rule.fullDelete ? {gap: 8} : undefined}>
          {content}
          {rule.detail && <div>{rule.detail}</div>}
          <TargetInput rule={rule} onChange={text => { value = text; dialog.update({okButtonProps: props()}); }}/>
          {rule.fullDelete && <Checkbox onChange={e => { scope = e.target.checked; dialog.update({okButtonProps: props()}); }}>{consent ?? '我已确认上述删除范围及不可撤销的后果'}</Checkbox>}
        </div>,
        onOk: () => {
          if (!matches(rule, proof())) return Promise.reject(new Error('请核对操作目标'));
          pending.current = undefined; resolve(proof());
        }, onCancel: cancel,
      });
      pending.current = () => { dialog.destroy(); cancel(); };
    });
  };
}
