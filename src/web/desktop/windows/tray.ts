import { appTokens } from '../../../shared/appearance';
import { trayCommands, type TrayBridge, type TrayCommand } from '../../../shared/desktop-tray';
import '../windows-menu.css';
import './tray.css';

declare global { interface Window { dbForesterTray: TrayBridge } }
const bridge = window.dbForesterTray;
const menu = document.querySelector<HTMLElement>('[role=menu]')!;
const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role=menuitem]'));
const actions = ['restore', 'quit'] as const;
let chosen = false;

function choose(action: TrayCommand) {
  if (chosen) return;
  chosen = true;
  bridge.choose(action);
}

menu.style.fontFamily = appTokens.fontFamily;
items.forEach((item, index) => {
  item.textContent = trayCommands[actions[index]];
  item.onclick = () => choose(actions[index]);
  item.onpointerenter = () => item.focus();
});
document.addEventListener('pointerdown', event => {
  if (!menu.contains(event.target as Node)) choose('dismiss');
});
document.addEventListener('keydown', event => {
  const current = items.findIndex(item => item === document.activeElement);
  let next: number;
  switch (event.key) {
    case 'ArrowUp': next = current <= 0 ? items.length - 1 : current - 1; break;
    case 'ArrowDown': next = (current + 1) % items.length; break;
    case 'Home': next = 0; break;
    case 'End': next = items.length - 1; break;
    case 'Enter': case ' ': event.preventDefault(); choose(actions[Math.max(current, 0)]); return;
    case 'Tab': case 'Escape': event.preventDefault(); choose('dismiss'); return;
    default: return;
  }
  event.preventDefault();
  items[next].focus();
});

bridge.ready(document.body.offsetWidth, document.body.offsetHeight);
