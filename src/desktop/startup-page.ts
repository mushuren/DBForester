import { productName } from '../shared/brand.js';
import { appTokens, titleColor, windowsBar } from '../shared/appearance.js';

export const desktopBackground = appTokens.colorBgLayout;

// Embed the packaged SVGs before the local HTTP service starts.
export function createStartupPage(icon: Buffer, titlebarIcon?: Buffer): string {
  const svgUrl = (svg: Buffer) => 'data:image/svg+xml;base64,' + svg.toString('base64');
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>${productName}</title>
  <style>
    :root { color-scheme: light; font-family: ${appTokens.fontFamily}; color: ${titleColor}; background: ${desktopBackground}; -webkit-font-smoothing: antialiased; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100dvh; display: grid; grid-template-rows: 1fr; user-select: none; }
    body.has-titlebar { grid-template-rows: ${windowsBar.height}px 1fr; }
    .startup-titlebar { display: flex; align-items: center; gap: ${windowsBar.gap}px; margin-left: env(titlebar-area-x, 0px); width: env(titlebar-area-width, calc(100% - 144px)); padding: 0 ${windowsBar.inset}px; border-bottom: 1px solid #dfe8e3; -webkit-app-region: drag; app-region: drag; font-size: ${windowsBar.fontSize}px; font-weight: ${windowsBar.fontWeight}; }
    .startup-titlebar img { width: ${windowsBar.logo}px; height: ${windowsBar.logo}px; flex: none; }
    .startup-titlebar span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    .startup-main { display: grid; place-items: center; padding: 32px; min-width: 0; }
    .startup-brand { display: flex; flex-direction: column; align-items: center; text-align: center; }
    h1 { margin: 22px 0 8px; font-size: 26px; line-height: 1.3; letter-spacing: -.5px; font-weight: 600; }
    .startup-description { margin: 0; font-size: 13px; line-height: 1.6; color: #64776f; }
    .startup-status { display: flex; align-items: center; gap: 10px; margin-top: 30px; font-size: 13px; line-height: 20px; color: #64776f; }
    .startup-spinner { width: 16px; height: 16px; border: 2px solid #d8e6df; border-top-color: ${appTokens.colorPrimary}; border-radius: 50%; animation: startup-spin .9s linear infinite; }
    @keyframes startup-spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .startup-spinner { animation: none; } }
  </style>
</head>
<body${titlebarIcon ? ' class="has-titlebar"' : ''}>
  ${titlebarIcon ? `<header class="startup-titlebar" aria-hidden="true"><img src="${svgUrl(titlebarIcon)}" alt=""><span>${productName}</span></header>` : ''}
  <main class="startup-main">
    <div class="startup-brand">
      <img class="startup-icon" src="${svgUrl(icon)}" alt="" width="72" height="72">
      <h1>${productName}</h1>
      <p class="startup-description">数据库管理工作台</p>
      <div class="startup-status" role="status" aria-live="polite"><span class="startup-spinner" aria-hidden="true"></span><span>正在启动…</span></div>
    </div>
  </main>
</body>
</html>`;
}
