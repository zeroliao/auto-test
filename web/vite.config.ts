import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
export default defineConfig({ root: fileURLToPath(new URL('.', import.meta.url)), esbuild: { jsx: 'automatic' }, build: { outDir: '../dist/web', emptyOutDir: true }, server: { host: '127.0.0.1', strictPort: true, proxy: { '/api': { target: 'http://127.0.0.1:4173', changeOrigin: true, configure(proxy) { proxy.on('proxyReq', (request) => request.setHeader('origin', 'http://127.0.0.1:4173')); } } } } });
