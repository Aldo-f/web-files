import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'

import vue from '@vitejs/plugin-vue'
import { defineConfig, type Plugin } from 'vite'
import vueDevTools from 'vite-plugin-vue-devtools'
import { licenses } from './licenses/plugin.ts'

const notices = licenses()

/**
 * `connect-src 'none'` makes the browser enforce that files stay on this PC: the page
 * can't send requests. Only for builds, because the dev server needs a connection.
 */
const contentSecurityPolicy: Plugin = {
  name: 'content-security-policy',
  apply: 'build',
  transformIndexHtml: () => [
    {
      tag: 'meta',
      injectTo: 'head-prepend',
      attrs: {
        'http-equiv': 'Content-Security-Policy',
        content: [
          "default-src 'none'",
          // 7-Zip is a WebAssembly program. It runs in a worker that has to follow these rules too.
          "script-src 'self' 'wasm-unsafe-eval'",
          "worker-src 'self' blob:",
          "manifest-src 'self'",
          "style-src 'self'",
          // Word documents carry their pictures as data.
          "img-src 'self' blob: data:",
          'media-src blob:',
          'frame-src blob:',
          "connect-src 'none'",
          "base-uri 'none'",
          "form-action 'none'",
        ].join('; '),
      },
    },
  ],
}

/** Adds a service worker that stores the whole site, so it opens without a connection. */
const offline: Plugin = {
  name: 'offline',
  apply: 'build',
  enforce: 'post',
  generateBundle(_, bundle) {
    const template = readFileSync(new URL('./src/serviceWorker.js', import.meta.url), 'utf8')
    // The worker contains 7-Zip already, so the separate .wasm file is never used.
    const built = Object.keys(bundle).filter((file) => !/^index\.html$|\.wasm$/.test(file))
    const files = ['./', ...built, ...readdirSync('public')]
    const contents = Object.values(bundle).map((file) => ('code' in file ? file.code : file.source))
    const version = createHash('sha256').update(contents.join()).digest('hex').slice(0, 12)
    this.emitFile({
      type: 'asset',
      fileName: 'sw.js',
      source: template
        .replace('__VERSION__', version)
        .replace("['__FILES__']", JSON.stringify(files)),
    })
  },
}

// https://vite.dev/config/
export default defineConfig({
  // Relative addresses, so the site also works in a subfolder such as GitHub Pages.
  base: './',
  // The notices come first, so they are stored for use without a connection too.
  plugins: [vue(), vueDevTools(), contentSecurityPolicy, notices.main, offline],
  worker: { plugins: () => [notices.worker] },
  // The worker with 7-Zip is large, but only loads when it is needed.
  build: { chunkSizeWarningLimit: 4000 },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
})
