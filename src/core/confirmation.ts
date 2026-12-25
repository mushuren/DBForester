import { matches, type Requirement } from '../shared/confirmation.js';
import type { Confirmation } from '../shared/contracts.js';
import { AppError } from './errors.js';

export function requireConfirmation(rule: Requirement, proof?: Confirmation) {
  if (matches(rule, proof)) return;
  if (proof === undefined && rule.level !== 'direct')
    throw new AppError(409, 'CONFIRMATION_REQUIRED', '请先核对操作目标。', 'failed', { requirement: rule });
  throw new AppError(409, 'CONFIRMATION_CHANGED', '操作目标或确认内容不匹配，请重新核对。');
}
