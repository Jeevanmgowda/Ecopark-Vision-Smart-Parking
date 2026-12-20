import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'react-vendor', test: /node_modules\/(react|react-dom|scheduler)\// },
            { name: 'router', test: /node_modules\/react-router/ },
            { name: 'supabase', test: /node_modules\/@supabase\// },
          ],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8010', changeOrigin: true },
      '/ws': {
        target: 'ws://127.0.0.1:8010',
        ws: true,
        configure: proxy => {
          proxy.on('error', err => {
            if ((err as NodeJS.ErrnoException).code === 'ECONNRESET') return
            console.error('[ws proxy error]', err.message)
          })
          proxy.on('proxyReqWs', (_proxyReq, _req, socket) => {
            socket.on('error', err => {
              if ((err as NodeJS.ErrnoException).code === 'ECONNRESET') return
              console.error('[ws socket error]', err.message)
            })
          })
        },
      },
    },
  },
})
