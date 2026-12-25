import type { PreferenceChange, QueryLayout, ScreenSize, WorkbenchPreferences } from '../../../shared/workbench-preferences';

export function screenSize(width: number): ScreenSize {
  return width <= 720 ? 'narrow' : width <= 1100 ? 'compact' : 'wide';
}

export function editorBounds(panel: number) {
  return {min: 152, max: Math.max(152, Math.min(8192, Math.floor(panel - 246)))};
}

export function fitHeight(value: number, panel: number) {
  const {min, max} = editorBounds(panel);
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function sameLayout(a: QueryLayout, b: Pick<QueryLayout, 'mode' | 'screen'>) {
  return a.mode === b.mode && a.screen === b.screen;
}

export function withPreference(current: WorkbenchPreferences, change: PreferenceChange): WorkbenchPreferences {
  if ('editor' in change) return {...current, editor: change.editor};
  if ('layout' in change)
    return {...current, layouts: [...current.layouts.filter(row => !sameLayout(row, change.layout)), change.layout]};
  return current.source && current.source === change.source ? {...current, autoPreview: change.autoPreview} : current;
}
