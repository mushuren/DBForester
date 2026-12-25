import { Button, Tooltip, type ButtonProps } from 'antd';
import type { ReactNode } from 'react';
import { blocked, type Decision } from '../../../shared/permissions';

export function AccessHint({reason,label,children,placement='top'}:{reason?:string;label?:string;children:ReactNode;placement?:'top'|'left'|'right'}) {
  if (!reason) return <>{children}</>;
  return <Tooltip title={reason} placement={placement} trigger={['hover','focus']} mouseEnterDelay={0.5} fresh>
    <span className="access-hint" tabIndex={0} role="group" aria-disabled="true" aria-label={label}>{children}</span>
  </Tooltip>;
}

export function AccessButton({decision,reason,disabled,children,...props}:ButtonProps & {decision?:Decision;reason?:string}) {
  const restriction=reason || blocked(decision);
  const label=props['aria-label'] ?? (typeof children==='string'?children:undefined);
  return <AccessHint reason={restriction} label={label}>
    <Button {...props} disabled={disabled || !!restriction}>{children}</Button>
  </AccessHint>;
}

export function accessItem(key:string,label:string,decision:Decision) {
  const reason=blocked(decision);
  return {key,disabled:!!reason,label:<AccessHint placement="left" label={label} reason={reason}>{label}</AccessHint>};
}
