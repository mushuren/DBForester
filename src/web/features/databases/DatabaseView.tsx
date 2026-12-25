import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { reads } from '../../shared/api/queries';
import { initialView, type DatabaseView } from './databaseMetrics';

const ViewContext = createContext<{
  view: DatabaseView;
  update: (changes: Partial<DatabaseView>) => void;
  statsScope: string;
} | null>(null);

// Resource changes remount WorkspacePages. The list belongs to the connection instead.
export function DatabaseViewProvider({ scope, children }: { scope: string; children: ReactNode }) {
  const [view, setView] = useState(initialView);
  const statsScope = scope + '\u001fstats';
  useEffect(() => () => reads.clear(statsScope), [statsScope]);
  return <ViewContext.Provider value={{ view, statsScope, update: changes => setView(old => ({ ...old, ...changes })) }}>
    {children}
  </ViewContext.Provider>;
}

export function useDatabaseView() {
  return useContext(ViewContext)!;
}
