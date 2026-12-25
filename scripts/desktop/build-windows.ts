import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';

// Keep the privileged window's local entry point out of the HTTP workspace.
if (process.platform === 'win32') {
  const root = fileURLToPath(new URL('../../src/web/desktop/windows/', import.meta.url));
  await build({
    configFile: false,
    root,
    base: './',
    publicDir: false,
    plugins: [react()],
    build: {
      target: 'es2022',
      rollupOptions: { input: [root + 'index.html', root + 'tray.html'] },
      outDir: fileURLToPath(new URL('../../dist/desktop/windows/', import.meta.url)),
      emptyOutDir: true,
    },
  });
}
