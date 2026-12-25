import type { DesktopExitRequest } from './desktop-exit.js';

interface Question {
  title: string;
  message: string;
  detail: string;
  buttons: string[];
}

export type DesktopPrompt =
  | { kind: 'close'; question: Question & { checkboxLabel: string } }
  | { kind: 'reload'; question: Question }
  | { kind: 'exit'; request: DesktopExitRequest };

export type PromptChoice =
  | { action: 'cancel' }
  | { action: 'confirm'; remember?: boolean }
  | { action: 'tray'; remember: boolean }
  | { action: 'review'; draftId: string };

export interface PromptBridge {
  receive(listener: (id: string, prompt: DesktopPrompt) => void): void;
  layout(id: string, height: number): void;
  choose(id: string, choice: PromptChoice): void;
  failed(): void;
}

// A renderer can only return one of the choices actually presented by the host.
export function validChoice(prompt: DesktopPrompt, value: unknown): value is PromptChoice {
  if (!value || typeof value !== 'object' || !('action' in value)) return false;
  if (value.action === 'cancel') return true;
  if (prompt.kind === 'close') {
    return (value.action === 'confirm' || (value.action === 'tray' && prompt.question.buttons.length === 3))
      && 'remember' in value && typeof value.remember === 'boolean';
  }
  if (value.action === 'confirm') return true;
  return prompt.kind === 'exit' && value.action === 'review' && 'draftId' in value
    && !!prompt.request.snapshot.drafts?.some(item => item.id === value.draftId);
}
