export type FilterEditor = 'visual' | 'json';
export type ScreenSize = 'narrow' | 'compact' | 'wide';
export interface QueryLayout {
  mode: 'query' | 'native' | 'aggregate';
  screen: ScreenSize;
  height: number | null;
  collapsed: boolean;
}
export interface WorkbenchPreferences {
  editor: FilterEditor;
  layouts: QueryLayout[];
  autoPreview: boolean;
  source?: string;
}
export type PreferenceChange =
  | {editor: FilterEditor}
  | {layout: QueryLayout}
  | {autoPreview: boolean; connection_id: string; source: string};
export const defaultPreferences: WorkbenchPreferences = {
  editor: 'visual', layouts: [], autoPreview: false,
};
