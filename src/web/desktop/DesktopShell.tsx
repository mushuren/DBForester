import { appTokens, titleColor, windowsBar } from '../../shared/appearance';
import { productName } from '../../shared/brand';
import { cloneElement, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Alert, Dropdown, type MenuProps } from 'antd';
import { CheckOutlined } from '@ant-design/icons';
import AboutDialog from '../shared/ui/AboutDialog';
import { BrandIcon } from '../shared/ui/Brand';
import { desktop } from './bridge';
import { reviewPendingEdit } from '../shared/workspace/pendingEdits';
import { captureEditTarget, type EditTarget } from './editing';
import { desktopLayer } from './layers';
import { closeChoices, isDesktopEditCommand, type DesktopCommand, type DesktopEditCommand, type DesktopNotification, type DesktopWindowState } from '../../shared/desktop';
import './desktop.css';
import './windows-menu.css';
import DesktopUpdate from './DesktopUpdate';
import DesktopExitDialog from './DesktopExitDialog';

const groups = ['应用', '编辑', '窗口'] as const;
type Group = typeof groups[number];
const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
const editShortcuts: Record<string, DesktopEditCommand> = { z: 'undo', y: 'redo', x: 'cut', c: 'copy', v: 'paste', a: 'selectAll' };

function DesktopChrome() {
  const layer = useSyncExternalStore(desktopLayer.subscribe, desktopLayer.getSnapshot);
  const container = useCallback(() => layer ?? document.body, [layer]);
  const [state, setState] = useState<DesktopWindowState>({ focused: true, fullscreen: false, maximized: false, zoomFactor: 1 });
  const [open, setOpen] = useState<Group | null>(null);
  const [exitOpen, setExitOpen] = useState(false);
  const [about, setAbout] = useState(false);
  const [operationError, setOperationError] = useState('');
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const target = useRef<EditTarget | null>(null);
  const openRef = useRef(open); openRef.current = open;
  const windows = desktop!.platform === 'win32';
  const remember = () => { const captured = captureEditTarget(); if (captured) target.current = captured; };
  const showAbout = () => { remember(); setOpen(null); setAbout(true); };
  const closeAbout = () => { setAbout(false); requestAnimationFrame(() => target.current?.restore()); };
  const closeMenu = (restore = true) => {
    setOpen(null);
    if (restore) requestAnimationFrame(() => target.current?.restore());
  };
  const execute = async (command: DesktopCommand) => {
    setOperationError('');
    if (command === 'about') { showAbout(); return; }
    const selected = target.current;
    setOpen(null);
    await nextFrame();
    try {
      if (isDesktopEditCommand(command)) await selected?.execute(command);
      else await desktop!.runCommand(command);
    } catch { setOperationError('操作未完成，请重试。'); }
  };
  const handler = useRef<(command: DesktopNotification) => void>(() => {});
  handler.current = command => {
    if (exitOpen) return;
    remember();
    if (command === 'focusMenu') { setOpen(null); buttons.current[0]?.focus(); }
    else void execute(command);
  };
  useEffect(() => {
    const stopCommands = desktop!.onCommand(command => handler.current(command));
    const stopState = desktop!.onState(setState);
    const refresh = () => { void desktop!.getState().then(setState, () => {}); };
    const focus = () => { const captured = captureEditTarget(); if (captured) target.current = captured; };
    const keyboard = (event: KeyboardEvent) => {
      if (windows && event.key === 'F10' && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
        event.preventDefault(); handler.current('focusMenu');
      } else if (windows && event.ctrlKey && !event.altKey && !event.metaKey && !event.isComposing &&
        (openRef.current || document.activeElement?.closest('.desktop-menubar'))) {
        const key = event.key.toLowerCase(), command = editShortcuts[key];
        // Keep the focused editor's native shortcuts synchronous; menu focus uses the saved target.
        if (command && (!event.shiftKey || key === 'z')) {
          event.preventDefault(); event.stopPropagation(); handler.current(key === 'z' && event.shiftKey ? 'redo' : command);
        }
      }
    };
    refresh();
    window.addEventListener('resize', refresh);
    document.addEventListener('focusin', focus);
    document.addEventListener('keydown', keyboard, true);
    return () => { stopCommands(); stopState(); window.removeEventListener('resize', refresh); document.removeEventListener('focusin', focus); document.removeEventListener('keydown', keyboard, true); };
  }, []);
  useLayoutEffect(() => {
    if (!windows) return;
    const root = document.documentElement;
    root.classList.add('desktop-windows');
    root.style.setProperty('--desktop-chrome-height', windowsBar.height + 'px');
    return () => {
      root.classList.remove('desktop-windows');
      root.style.removeProperty('--desktop-chrome-height');
    };
  }, [windows]);
  useEffect(() => {
    if (!windows) return;
    // Announce a ready workspace without mounting the in-page confirmation.
    void desktop!.getExitState().catch(() => {});
    return desktop!.onReviewEdit?.(id => void reviewPendingEdit(id));
  }, [windows]);
  useEffect(() => { setOpen(null); }, [layer, state.fullscreen, exitOpen]);
  useEffect(() => { const close = () => { setAbout(false); setOpen(null); }; window.addEventListener('pending-edit-review', close); return () => window.removeEventListener('pending-edit-review', close); }, []);

  const menuItem = (key: DesktopCommand, label: string, shortcut?: string) => ({
    key, disabled: isDesktopEditCommand(key) && !target.current?.available(key),
    label: <span className="desktop-menu-row"><span>{label}</span>{shortcut && <kbd>{shortcut}</kbd>}</span>,
  });
  const items = (group: Group): MenuProps['items'] => group === '应用' ? [
    menuItem('restore', '显示窗口'),
    { key:'closePreference',label:'关闭窗口时',popupClassName:'desktop-menu-submenu',children:closeChoices.map(({command,value,label})=>({
      key:command,className:value===(state.closeBehavior??'ask')?'desktop-menu-checked':undefined,disabled:value==='tray'&&state.trayAvailable===false,
      label:<span className="desktop-menu-row"><span>{label}</span>
        {value===(state.closeBehavior??'ask')&&<CheckOutlined aria-label="已选择"/>}
      </span>,
    })) },
    { type: 'divider' }, menuItem('quit', '退出', 'Ctrl+Q'),
  ]
    : group === '编辑' ? [menuItem('undo', '撤销', 'Ctrl+Z'), menuItem('redo', '重做', 'Ctrl+Shift+Z'), { type: 'divider' },
      menuItem('cut', '剪切', 'Ctrl+X'), menuItem('copy', '复制', 'Ctrl+C'), menuItem('paste', '粘贴', 'Ctrl+V'), { type: 'divider' }, menuItem('selectAll', '全选', 'Ctrl+A')]
      : [menuItem('resetZoom', '实际大小', 'Ctrl+0'), menuItem('zoomIn', '放大', 'Ctrl++'), menuItem('zoomOut', '缩小', 'Ctrl+-'), { type: 'divider' },
        menuItem('minimize', '最小化'), menuItem('toggleFullscreen', state.fullscreen ? '退出全屏' : '进入全屏', 'F11')];
  const switchGroup = (offset: number, index: number) => {
    const next = (index + offset + 4) % 4;
    if (openRef.current) setOpen(next < 3 ? groups[next] : null);
    buttons.current[next]?.focus();
  };
  const popupKeys = (event: React.KeyboardEvent, index: number) => {
    const item=event.target as HTMLElement;
    if(item.closest('.ant-dropdown-menu-sub')||
      (event.key==='ArrowRight'&&item.closest('.ant-dropdown-menu-submenu-title')))return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeMenu(); }
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); event.stopPropagation(); switchGroup(event.key === 'ArrowRight' ? 1 : -1, index); }
  };
  const bar = <header className="desktop-titlebar" style={{ background: appTokens.colorBgLayout, color: titleColor, fontFamily: appTokens.fontFamily }} data-desktop-chrome data-focused={state.focused} data-fullscreen={state.fullscreen}>
    <div className="desktop-titlebar-inner" style={{ paddingInline: windowsBar.inset }}>
      <div className="desktop-brand" style={{ gap: windowsBar.gap, fontSize: windowsBar.fontSize, fontWeight: windowsBar.fontWeight }}>
        <BrandIcon size={windowsBar.logo}/><span>{productName}</span>
      </div>
      <nav className="desktop-menubar" role="menubar" aria-label="桌面菜单">
        {groups.map((group, index) => <Dropdown key={group} open={open === group} trigger={['click']} autoFocus
          getPopupContainer={trigger => trigger.closest<HTMLElement>('.desktop-titlebar') ?? container()} overlayClassName="desktop-menu-popup" placement="bottomLeft"
          onOpenChange={(visible, detail) => { if (detail.source === 'menu') return; if (visible) { remember(); setOpen(group); } else closeMenu(false); }}
          menu={{ items: items(group), selectable: false, onClick: ({ key }) => void execute(key as DesktopCommand) }}
          popupRender={menu => cloneElement(menu as ReactElement, { onKeyDownCapture: (event: React.KeyboardEvent) => popupKeys(event, index) })}>
          <button ref={element => { buttons.current[index] = element; }} type="button" role="menuitem" aria-haspopup="menu" aria-expanded={open === group}
            className="desktop-menu-trigger" onPointerDown={() => remember()}
            onPointerEnter={() => { if (open) setOpen(group); }}
            onKeyDown={event => {
              if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); switchGroup(event.key === 'ArrowRight' ? 1 : -1, index); }
              else if (event.key === 'ArrowDown') { event.preventDefault(); remember(); setOpen(group); }
              else if (event.key === 'Escape') { event.preventDefault(); closeMenu(); }
            }}>{group}</button>
        </Dropdown>)}
        <button ref={element => { buttons.current[3] = element; }} type="button" role="menuitem" className="desktop-menu-trigger" onPointerDown={remember}
          onClick={showAbout} onKeyDown={event => {
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); switchGroup(event.key === 'ArrowRight' ? 1 : -1, 3); }
            else if (event.key === 'Escape') { event.preventDefault(); closeMenu(); }
          }}>关于</button>
      </nav>
    </div>
  </header>;
  return <>
    {windows && createPortal(bar, container())}
    {operationError && createPortal(<Alert className="desktop-command-error" type="error" message={operationError} closable onClose={() => setOperationError('')}/>, container())}
    <AboutDialog open={about} getContainer={container} onClose={closeAbout}>
      <DesktopUpdate onLater={closeAbout}/>
    </AboutDialog>
    {!windows && <DesktopExitDialog onOpenChange={setExitOpen}/>}
  </>;
}

export default function DesktopShell({ children }: { children: ReactNode }) {
  return <>{children}{desktop && <DesktopChrome/>}</>;
}
