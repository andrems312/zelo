import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    port: 5173,
    // Em desenvolvimento, o Vite repassa /api para a API: mesma origem, como em produção.
    proxy: { '/api': { target: 'http://localhost:3333', changeOrigin: false } },
  },
  build: {
    target: 'es2022',
    sourcemap: 'hidden',
  },
});
