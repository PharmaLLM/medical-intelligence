import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const here = path => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig({
  root: here('./web'),
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@shared': here('./app/public') } },
  server: {
    fs: { allow: [here('.')] },
    proxy: { '/api': { target: `http://127.0.0.1:${process.env.MI_PORT || 4173}`, changeOrigin: false } }
  },
  build: {
    outDir: here('./dist'),
    emptyOutDir: true,
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false }
  }
})
