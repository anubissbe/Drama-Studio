// Contract for vite.config.mjs: the settings Electron and the packaged app
// depend on. Loads the config the same way Vite does (plain ESM import).
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'

const { default: config } = await import('../vite.config.mjs')
const root = path.resolve(import.meta.dirname, '..')

test('built assets use relative paths so dist/index.html loads over file://', () => {
  assert.equal(config.base, './')
  assert.equal(config.build.outDir, 'dist')
  assert.equal(config.build.assetsDir, 'assets')
  const output = config.build.rolldownOptions.output
  assert.equal(output.entryFileNames, 'assets/[name]-[hash].js')
  assert.equal(output.chunkFileNames, 'assets/[name]-[hash].js')
  assert.equal(output.assetFileNames, 'assets/[name]-[hash].[ext]')
  assert.equal(config.build.rollupOptions, undefined, 'Vite 8 reads rolldownOptions; rollupOptions is the deprecated alias')
})

test('dev server stays on IPv4 loopback port 5173 where electron/main.js looks', () => {
  assert.equal(config.server.host, '127.0.0.1')
  assert.equal(config.server.port, 5173)
})

test('the @ alias points at src/', () => {
  assert.equal(config.resolve.alias['@'], path.join(root, 'src'))
})

test('ComfyUI routes proxy to the local ComfyUI with rewritten Origin and Host', () => {
  const routes = Object.keys(config.server.proxy)
  for (const route of ['/system_stats', '/prompt', '/history', '/queue', '/interrupt', '/view', '/upload', '/workflow_templates', '/extensions', '/ws']) {
    assert.ok(routes.includes(route), `missing proxy route ${route}`)
  }
  assert.equal(config.server.proxy['/prompt'].target, 'http://127.0.0.1:8188')
  assert.equal(config.server.proxy['/prompt'].ws, undefined)
  assert.equal(config.server.proxy['/ws'].target, 'ws://127.0.0.1:8188')
  assert.equal(config.server.proxy['/ws'].ws, true)

  for (const [route, event] of [['/view', 'proxyReq'], ['/ws', 'proxyReqWs']]) {
    const handlers = {}
    config.server.proxy[route].configure({ on: (name, handler) => { handlers[name] = handler } })
    assert.deepEqual(Object.keys(handlers), [event])
    const headers = {}
    handlers[event]({ setHeader: (name, value) => { headers[name] = value } })
    assert.deepEqual(headers, { Origin: 'http://127.0.0.1:8188', Host: '127.0.0.1:8188' })
  }
})

test('dependency scan is limited to the renderer and its test fixtures', () => {
  assert.deepEqual(config.optimizeDeps.entries, ['index.html', 'tests/fixtures/*.html'])
})

test('the build keeps the Content-Security-Policy plugin', () => {
  const names = config.plugins.flat().filter(Boolean).map((plugin) => plugin.name)
  assert.ok(names.includes('drama-studio-csp'))
})

test('Tailwind CSS 4 runs as the Vite plugin, with no PostCSS config search', () => {
  const names = config.plugins.flat().filter(Boolean).map((plugin) => plugin.name)
  assert.ok(names.includes('@tailwindcss/vite:generate:build'))
  assert.deepEqual(config.css.postcss, {}, 'an inline PostCSS config stops Vite reading parent folders')
})
