import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: 'web',
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 4300,
    strictPort: true,
    proxy: {
      '/api': 'http://127.0.0.1:4310',
      '/ws': { target: 'ws://127.0.0.1:4310', ws: true },
    },
  },
})
