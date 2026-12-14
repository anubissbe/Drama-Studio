import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'
import process from 'node:process'
import contentSecurityPolicy from './scripts/vite-csp-plugin.mjs'

// Detect if building for Electron
const isElectron = process.env.ELECTRON === 'true'

// ComfyUI endpoints the dev server proxies to the local ComfyUI, rewriting
// Origin and Host so ComfyUI accepts the request.
const COMFY_HTTP_ROUTES = ['/system_stats', '/prompt', '/history', '/queue', '/interrupt', '/view', '/upload', '/workflow_templates', '/extensions']
function comfyProxy(protocol) {
  const isWs = protocol === 'ws'
  return {
    target: `${protocol}://127.0.0.1:8188`,
    ...(isWs ? { ws: true } : {}),
    changeOrigin: true,
    secure: false,
    configure: (proxy) => {
      proxy.on(isWs ? 'proxyReqWs' : 'proxyReq', (proxyReq) => {
        proxyReq.setHeader('Origin', 'http://127.0.0.1:8188')
        proxyReq.setHeader('Host', '127.0.0.1:8188')
      })
    },
  }
}

export default defineConfig({
  // Tailwind CSS 4 runs as a Vite plugin; the theme lives in src/index.css (@theme).
  plugins: [react(), tailwindcss(), contentSecurityPolicy()],
  // No PostCSS step any more. An inline (empty) config stops Vite from
  // searching parent folders for a postcss.config or package.json "postcss" key.
  css: {
    postcss: {},
  },
  // Use relative paths for Electron (file:// protocol)
  base: './',
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  server: {
    port: 5173,
    // electron/main.js loads http://127.0.0.1:5173. Vite's default 'localhost'
    // binds only ::1 on some Windows setups, which makes every dev port refuse
    // the connection and leaves the window on the splash screen.
    host: '127.0.0.1',
    // Native runtime builds can contain extracted Linux root filesystems with
    // system symlink cycles (for example /var/run -> /run). They are generated
    // artifacts, never renderer source, so keep Vite's recursive watcher out of
    // build/package output instead of letting chokidar terminate dev startup
    // with ELOOP.
    watch: {
      ignored: [
        '**/build/**',
        '**/release/**',
      ],
    },
    // Allow the JS Self-Profiling API in dev builds so playback performance
    // can be profiled from the console (new Profiler(...)).
    headers: {
      'Document-Policy': 'js-profiling',
    },
    // Proxy requests to ComfyUI to avoid CORS issues
    proxy: {
      ...Object.fromEntries(COMFY_HTTP_ROUTES.map((route) => [route, comfyProxy('http')])),
      '/ws': comfyProxy('ws'),
    },
  },
  build: {
    outDir: 'dist',
    // Ensure assets are relative for Electron
    assetsDir: 'assets',
    // Generate sourcemaps for debugging (optional, can disable for production)
    sourcemap: isElectron ? false : true,
    // Bundler options (Rolldown since Vite 8)
    rolldownOptions: {
      output: {
        // Consistent chunk naming
        chunkFileNames: 'assets/[name]-[hash].js',
        entryFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash].[ext]',
      },
    },
  },
  // Optimize deps for Electron
  optimizeDeps: {
    // Scan only the renderer and its browser test fixtures. Vite 8 otherwise
    // scans every .html in the repo, including the companion extension whose
    // tsconfig extends a generated .wxt/ file, and that fails the whole scan.
    entries: ['index.html', 'tests/fixtures/*.html'],
    exclude: [],
  },
})
