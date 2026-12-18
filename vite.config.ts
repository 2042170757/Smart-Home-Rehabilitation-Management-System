import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'path'

const apiTarget = process.env.VITE_API_TARGET || 'http://127.0.0.1:8000'
const port = Number(process.env.VITE_PORT || 5175)

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port,
    strictPort: true,
    proxy: {
      // 所有业务 API 统一走 Python（唯一数据源）；Node LLM 网关仅由 Python 内部调用。
      '/api': {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: Number(process.env.VITE_PREVIEW_PORT || 4175),
    strictPort: true,
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
})
