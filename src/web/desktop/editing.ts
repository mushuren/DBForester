import type { editor } from 'monaco-editor';
import type { DesktopEditCommand } from '../../shared/desktop';
import { desktop } from './bridge';

const editors = new WeakMap<HTMLElement, editor.IStandaloneCodeEditor>();
export function registerDesktopEditor(instance: editor.IStandaloneCodeEditor) {
  const node = instance.getDomNode();
  if (!node) return () => {};
  editors.set(node, instance);
  return () => { editors.delete(node); };
}
export interface EditTarget {
  available(command: DesktopEditCommand): boolean;
  restore(): void;
  execute(command: DesktopEditCommand): Promise<void>;
}
export function captureEditTarget(): EditTarget | null {
  const element = document.activeElement;
  if (!(element instanceof HTMLElement) || element.closest('[data-desktop-chrome], .desktop-menu-popup, .app-about')) return null;
  const host = element.closest<HTMLElement>('.monaco-editor');
  const instance = host ? editors.get(host) : undefined;
  if (instance?.hasTextFocus()) {
    const selection = instance.getSelections();
    const model = instance.getModel();
    const valid = () => !!host?.isConnected && instance.getModel() === model && !model?.isDisposed();
    const restore = () => { if (valid()) { instance.focus(); if (selection) instance.setSelections(selection); } };
    const available = (command: DesktopEditCommand) => valid() &&
      (!instance.getRawOptions().readOnly || command === 'copy' || command === 'selectAll');
    return { available, restore, execute: async command => {
      if (!available(command)) return;
      restore();
      if (command === 'undo' || command === 'redo') instance.trigger('desktop-menu', command, null);
      else if (command === 'selectAll') instance.trigger('desktop-menu', 'editor.action.selectAll', null);
      else await desktop?.runCommand(command);
    } };
  }
  const input = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element : null;
  const range = document.getSelection()?.rangeCount ? document.getSelection()!.getRangeAt(0).cloneRange() : null;
  const start = input?.selectionStart, end = input?.selectionEnd, direction = input?.selectionDirection;
  const editable = input ? !input.readOnly && !input.disabled : element.isContentEditable;
  const restore = () => {
    if (!element.isConnected) return;
    element.focus({ preventScroll: true });
    if (input && typeof start === 'number' && typeof end === 'number') input.setSelectionRange(start, end, direction ?? undefined);
    else if (range?.commonAncestorContainer.isConnected) { const selection = document.getSelection(); selection?.removeAllRanges(); selection?.addRange(range); }
  };
  const available = (command: DesktopEditCommand) => element.isConnected &&
    (command === 'copy' ? !!input || !!range?.toString() || element.isContentEditable : command === 'selectAll' ? !!input || element.isContentEditable : editable);
  return { available, restore, execute: async command => { if (available(command)) { restore(); await desktop?.runCommand(command); } } };
}
