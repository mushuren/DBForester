export function trustedDesktopCaller(sender: number, owner: number, mainFrame: boolean, url: string, origin: string): boolean {
  if (sender !== owner || !mainFrame || !origin) return false;
  try { return new URL(url).origin === new URL(origin).origin && new URL(url).protocol === 'http:'; }
  catch { return false; }
}
export function documentationLink(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.origin !== 'https://www.mongodb.com' || !url.pathname.startsWith('/docs/') ||
        url.username || url.password || url.search) return null;
    return url.href;
  } catch { return null; }
}
