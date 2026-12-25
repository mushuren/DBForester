import { packageName } from '../../../shared/brand';
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Editor, { loader, type OnMount } from '@monaco-editor/react';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import 'monaco-editor/esm/vs/editor/contrib/suggest/browser/suggestController.js';
import 'monaco-editor/esm/vs/editor/contrib/snippet/browser/snippetController2.js';
import 'monaco-editor/esm/vs/editor/contrib/find/browser/findController.js';
import 'monaco-editor/esm/vs/editor/contrib/folding/browser/folding.js';
import 'monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution.js';
import 'monaco-editor/esm/vs/language/json/monaco.contribution';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import { usePageActive } from '../workspace/activity';
import { JsonSurface, type JsonSurfaceState } from './JsonSurface';
import { registerDesktopEditor } from '../../desktop/editing';
self.MonacoEnvironment = { getWorker: (_id: string, label: string) => label === 'json' ? new JsonWorker() : new EditorWorker() };
loader.config({ monaco });

const expandedKey = 'dbForesterJsonExpanded';

export interface EditorProps {
  value: string; onChange?: (value: string) => void; height?: number; readOnly?: boolean; label?: string; fill?: boolean; active?: boolean;
  scrollPosition?: {left:number;top:number};
  suggest?: (before:string,after:string) => {label:string;insert:string;detail:string}[];
  diagnostic?: string; diagnosticRevision?: number; compact?: boolean; language?: 'javascript' | 'json'; actions?: React.ReactNode;
}

const MonacoContent = memo(function MonacoContent({ value, onChange, height = 244, readOnly = false, expanded, scrollEnabled, collapse, fill = false, active: enabled = true, diagnostic, diagnosticRevision, suggest, scrollPosition, compact, language = 'json' }: EditorProps & JsonSurfaceState) {
  const pageActive = usePageActive();
  const active = pageActive && enabled;
  const host = useRef<HTMLDivElement>(null);
  const instance = useRef<monaco.editor.IStandaloneCodeEditor>();
  const latest = useRef(onChange); latest.current = onChange;
  const close = useRef(collapse); close.current = collapse;
  const expandedContext = useRef<monaco.editor.IContextKey<boolean>>();
  const changed = useCallback((v: string | undefined) => latest.current?.(v || ''), []);
  const [ready, setReady] = useState(false);
  const [contentHeight, setContentHeight] = useState(compact ? 38 : 84);
  const inlineHeight = compact ? Math.max(38, Math.min(contentHeight, height)) : Math.max(84, Math.min(contentHeight, Math.max(184, Math.min(height, 244))));
  const editorUsesHorizontalScroll = value.length > 512*1024;
  const options = useMemo<monaco.editor.IStandaloneEditorConstructionOptions>(() => ({
    readOnly, minimap: { enabled: false }, fontSize: 14, lineHeight: 20, scrollBeyondLastLine: false,
    wordWrap: editorUsesHorizontalScroll ? 'off' : 'on', automaticLayout: false, tabSize: 2, padding: compact ? { top: 8, bottom: 8 } : { top: 12, bottom: 12 },
    lineNumbersMinChars: 3, quickSuggestions: suggest ? { other:true, strings:true, comments:false } : false,
    wordBasedSuggestions:suggest ? 'off' : undefined,
    scrollbar: { handleMouseWheel: false, alwaysConsumeMouseWheel: false },
  }), [editorUsesHorizontalScroll]);
  const mounted = useCallback<OnMount>(editor => {
    instance.current = editor; setReady(true);
    const unregisterDesktopEditor = registerDesktopEditor(editor);
    expandedContext.current = editor.createContextKey(expandedKey, false);
    const collapseAction = editor.addAction({
      id: `${packageName}.collapse-json`, label: '收起 JSON', keybindings: [monaco.KeyCode.Escape],
      precondition: `${expandedKey} && !findWidgetVisible && !suggestWidgetVisible && !parameterHintsVisible && !inSnippetMode`,
      run: () => close.current(),
    });
    setContentHeight(editor.getContentHeight());
    const content = editor.onDidContentSizeChange(event => {
      if (event.contentHeightChanged) setContentHeight(event.contentHeight);
    });
    // Content-free IDs are used by the browser lifecycle regression probes.
    const node = editor.getDomNode()!, model = editor.getModel()!;
    node.dataset.editorInstance = editor.getId(); node.dataset.editorModel = model.uri.toString();
    model.onWillDispose(() => { node.dataset.editorModelDisposed = 'true'; });
    editor.onDidDispose(() => { unregisterDesktopEditor(); content.dispose(); collapseAction.dispose(); node.dataset.editorDisposed = 'true'; });
  }, []);
  useLayoutEffect(() => {
    expandedContext.current?.set(expanded);
    instance.current?.updateOptions({ readOnly, scrollbar: {
      handleMouseWheel: active && (scrollEnabled || fill),
      vertical: readOnly && !expanded && !fill ? 'hidden' : 'auto', horizontal: editorUsesHorizontalScroll ? 'auto' : 'hidden',
    } });
  }, [active, scrollEnabled, expanded, readOnly, ready, fill, editorUsesHorizontalScroll]);
  useLayoutEffect(() => {
    const editor = instance.current;
    if (!active || !ready || !diagnostic || !editor) return;
    const point = diagnostic.match(/第 (\d+) 行，第 (\d+) 列/);
    if (!point) return;
    const location = { lineNumber:Number(point[1]), column:Number(point[2]) };
    editor.setPosition(location);
    editor.revealPositionInCenter(location);
    editor.focus();
  }, [ready, active, diagnostic, diagnosticRevision]);
  useLayoutEffect(() => {
    const editor = instance.current;
    if (!ready || !scrollPosition || !editor) return;
    const frame = requestAnimationFrame(() => editor.setScrollPosition({scrollTop:scrollPosition.top,scrollLeft:scrollPosition.left}));
    const subscription = editor.onDidScrollChange(event => {
      scrollPosition.top = event.scrollTop;
      scrollPosition.left = event.scrollLeft;
    });
    return () => { cancelAnimationFrame(frame); subscription.dispose(); };
  }, [ready,scrollPosition]);
  const assist = useRef(suggest);
  assist.current = suggest;
  useLayoutEffect(() => {
    const editor = instance.current;
    if (!active || !ready || !editor || !assist.current || readOnly) return;
    const provider = monaco.languages.registerCompletionItemProvider(language, {
      triggerCharacters:['$', '.', '"', '{'],
      provideCompletionItems(model, position) {
        if (model !== editor.getModel() || !assist.current) return { suggestions:[] };
        const before = model.getValueInRange(new monaco.Range(Math.max(1,position.lineNumber-10),1,position.lineNumber,position.column)).slice(-2000);
        const after = model.getLineContent(position.lineNumber).slice(position.column-1);
        const prefix = before.match(/[\w$\u0080-\uffff.]*$/)?.[0] ?? '';
        const token = language === 'javascript' && !/["'][\w$.\u0080-\uffff]*$/.test(before) ? prefix.split('.').at(-1)! : prefix;
        const range = new monaco.Range(position.lineNumber,position.column-token.length,position.lineNumber,position.column);
        return { suggestions:assist.current(before,after).map(({label,detail,insert}) => ({
          label,detail,range,kind:label.endsWith('()') ? monaco.languages.CompletionItemKind.Method : monaco.languages.CompletionItemKind.Field,
          insertText:label.endsWith('()') ? insert.slice(0,-1)+'$0)' : insert,
          insertTextRules:label.endsWith('()') ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
        })) };
      },
    });
    return () => provider.dispose();
  }, [active,ready,language,readOnly,!!suggest]);
  const dimensions = useRef({ width: 0, height: 0 });
  useLayoutEffect(() => {
    if (!active || !ready || !host.current) return;
    let frame = 0;
    const layout = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const element = host.current, editor = instance.current;
        if (!element || !editor) return;
        const width = element.clientWidth, measuredHeight = element.clientHeight;
        if (width > 0 && measuredHeight > 0 && (dimensions.current.width !== width || dimensions.current.height !== measuredHeight)) {
          const view = editor.saveViewState();
          dimensions.current = { width, height: measuredHeight };
          editor.layout(dimensions.current);
          if (view) editor.restoreViewState(view);
          const node = editor.getDomNode();
          if (node) node.dataset.editorLayouts = String(Number(node.dataset.editorLayouts || 0) + 1);
        }
      });
    };
    const observer = new ResizeObserver(layout); observer.observe(host.current); layout();
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [active, ready]);
  return <div ref={host} className="json-monaco-content" style={{ height: expanded || fill ? '100%' : inlineHeight }}>
    <Editor height="100%" language={language} value={value} onChange={changed} onMount={mounted}
      loading={<div className="editor-loading">加载编辑器…</div>} options={options}/>
  </div>;
});

export default memo(function JsonEditor(props: EditorProps) {
  return <JsonSurface value={props.value} label={props.label} readOnly={!!props.readOnly} fill={props.fill} active={props.active} actions={props.actions} compact={props.compact}>
    {state => <MonacoContent {...props} {...state}/>}
  </JsonSurface>;
});
