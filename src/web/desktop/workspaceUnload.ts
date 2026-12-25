import { desktop } from './bridge';

// The project's DOM declarations predate the Navigation API. An absent API or
// an ambiguous navigation must go through ordinary beforeunload protection.
interface WorkspaceNavigation extends EventTarget {
  currentEntry: { key: string } | null;
}
interface WorkspaceNavigateEvent extends Event {
  navigationType: string;
  destination: { url: string };
  formData: FormData | null;
  downloadRequest: string | null;
}

export function protectWorkspace(hasRisk: () => boolean) {
  const confirm = desktop?.platform === 'win32' ? desktop.confirmReload : undefined;
  const navigation = confirm ? (window as Window & { navigation?: WorkspaceNavigation }).navigation : undefined;
  let active = true;
  let asking = false;
  let replaying = false;
  const beforeUnload = (event: BeforeUnloadEvent) => {
    if (replaying && event.isTrusted) { replaying = false; return; }
    if (hasRisk()) { event.preventDefault(); event.returnValue = ''; }
  };
  const navigate = (event: Event) => {
    const request = event as WorkspaceNavigateEvent;
    const key = navigation?.currentEntry?.key;
    const url = location.href;
    if (!confirm || !key || replaying || !request.isTrusted || !request.cancelable || request.defaultPrevented
      || request.navigationType !== 'reload' || request.destination.url !== url
      || request.formData || request.downloadRequest !== null || !hasRisk()) return;
    request.preventDefault();
    if (asking) return;
    asking = true;
    void confirm().then(approved => {
      if (!approved || !active || location.href !== url || navigation?.currentEntry?.key !== key) return;
      // The exemption only exists on this synchronous reload call stack. Never
      // leave an allow-next-navigation flag behind on a cancelled request.
      replaying = true;
      try { location.reload(); } finally { replaying = false; }
    }, () => {}).finally(() => { asking = false; });
  };
  navigation?.addEventListener('navigate', navigate);
  window.addEventListener('beforeunload', beforeUnload);
  return () => {
    active = false;
    navigation?.removeEventListener('navigate', navigate);
    window.removeEventListener('beforeunload', beforeUnload);
  };
}
