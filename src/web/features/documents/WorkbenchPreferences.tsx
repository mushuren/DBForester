import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { App } from 'antd';
import { defaultPreferences, type PreferenceChange, type QueryLayout, type WorkbenchPreferences } from '../../../shared/workbench-preferences';
import { api, loginGeneration } from '../../shared/api/api';
import type { Connection } from '../../shared/types';
import { editorBounds, fitHeight, sameLayout, screenSize, withPreference } from './layoutModel';

const path = '/auth/me/workbench-preferences';
const Preferences = createContext<{
  value: WorkbenchPreferences;
  loaded: boolean;
  savingPreview?: boolean;
  save: (change: PreferenceChange) => void;
  screen: QueryLayout['screen'];
}>({value:defaultPreferences, loaded:false, save:()=>{}, screen:'wide'});

// Serialize writes, including when the connection changes during a resize.
let pending = Promise.resolve();
export function WorkbenchPreferenceProvider({connection, children}: {connection: Connection; children: ReactNode}) {
  const {message} = App.useApp();
  const [screen, setScreen] = useState(() => screenSize(window.innerWidth));
  const [value, setValue] = useState(defaultPreferences);
  const [loaded, setLoaded] = useState(false);
  const [savingPreview,setSavingPreview] = useState<boolean>();
  const early = useRef<PreferenceChange[]>([]);
  const previewVersion = useRef(0);
  useEffect(() => {
    const resize = () => setScreen(screenSize(window.innerWidth));
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    async function load() {
      let prefs = defaultPreferences;
      try {
        await pending;
        if (signal.aborted) return;
        prefs = await api<WorkbenchPreferences>(path + '?connection_id=' + encodeURIComponent(connection.id), {signal});
        if (!prefs.source || prefs.source !== connection.source_id) prefs = {...prefs, source:undefined, autoPreview:false};
      } catch {
        if (!signal.aborted) void message.warning('未能读取工作台偏好，已使用默认设置。');
      }
      if (!signal.aborted) {
        setValue(early.current.reduce(withPreference, prefs));
        early.current = [];
        setLoaded(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [connection.id, connection.source_id, message]);

  const save = useCallback((change: PreferenceChange) => {
    const generation = loginGeneration();
    const preview = 'autoPreview' in change;
    if (preview) setSavingPreview(change.autoPreview);
    const version = preview ? ++previewVersion.current : 0;
    // Never enable a background read before the server accepts its exact source.
    if (!preview || !change.autoPreview) {
      if (!loaded) early.current.push(change);
      setValue(current => withPreference(current, change));
    }
    pending = pending.then(async () => {
      if (generation !== loginGeneration()) return;
      try {
        await api(path, {method:'PUT', body:JSON.stringify(change)});
        if (preview && version === previewVersion.current) setValue(current => withPreference(current, change));
      } catch {
        if (generation === loginGeneration()) void message.warning('工作台偏好未保存，请重试。');
      } finally {
        if (preview && version === previewVersion.current) setSavingPreview(undefined);
      }
    });
  }, [loaded, message]);
  return <Preferences.Provider value={useMemo(() => ({value, loaded, save, screen, savingPreview}), [value, loaded, save, screen, savingPreview])}>
    {children}
  </Preferences.Provider>;
}

export const useWorkbenchPreferences = () => useContext(Preferences);

export function useQueryLayout(mode: QueryLayout['mode'], active: boolean) {
  const {value, save, screen} = useWorkbenchPreferences();
  const layout = value.layouts.find(row => sameLayout(row, {mode, screen})) ?? {mode, screen, height:null, collapsed:false};
  const panel = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(600);
  const [drag, setDrag] = useState<number>();
  const [revealed, setRevealed] = useState<QueryLayout['mode']>();
  useLayoutEffect(() => {
    const element = panel.current;
    if (!active || !element) return;
    const resize = () => setAvailable(element.clientHeight);
    const observer = new ResizeObserver(resize);
    resize();
    observer.observe(element);
    return () => observer.disconnect();
  }, [active]);
  useEffect(() => {
    setDrag(undefined);
    setRevealed(current => current === mode ? current : undefined);
  }, [mode, screen]);
  const collapsed = layout.collapsed && revealed !== mode;
  const {min,max} = editorBounds(available);
  const height = drag ?? (layout.height == null ? undefined : fitHeight(layout.height, available));
  const persist = (height: number | null) => save({layout:{...layout, height, collapsed:false}});
  const divider = screen !== 'narrow' && !collapsed && <div role="separator" aria-label="调整查询区域高度"
    aria-orientation="horizontal" aria-valuemin={min} aria-valuemax={max} aria-valuenow={height ?? min}
    tabIndex={0} className="dq-divider"
    onDoubleClick={() => persist(null)}
    onPointerDown={e => {
      e.currentTarget.setPointerCapture(e.pointerId);
      e.currentTarget.dataset.start = String(e.currentTarget.previousElementSibling!.clientHeight - e.clientY);
    }}
    onPointerMove={e => {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) setDrag(fitHeight(e.clientY + Number(e.currentTarget.dataset.start), available));
    }}
    onLostPointerCapture={() => setDrag(undefined)}
    onPointerUp={e => {
      if (drag !== undefined) persist(fitHeight(e.clientY + Number(e.currentTarget.dataset.start), available));
    }}
    onKeyDown={e => {
      if (!['ArrowUp','ArrowDown','Home','End'].includes(e.key)) return;
      e.preventDefault();
      const next = e.currentTarget.previousElementSibling!.clientHeight + (e.key === 'ArrowUp' ? -24 : 24);
      persist(e.key === 'Home' ? min : e.key === 'End' ? max : fitHeight(next, available));
    }} />;
  return { panel, collapsed, height, divider,
    reveal: (next = mode) => setRevealed(next),
    toggle: () => {
      setRevealed(undefined);
      save({layout:{...layout, collapsed:!collapsed}});
    },
  };
}
