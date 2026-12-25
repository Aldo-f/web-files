import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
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

const ZIP_FETCH = 'await fetch(uri)'

/**
 * zip.js fetches a program that is already part of its code, and uses that copy when fetching
 * fails. The security policy blocks the request, so this leaves it out.
 */
const zipWithoutFetch: Plugin = {
  name: 'zip-without-fetch',
  apply: 'build',
  transform(code, id) {
    if (!/zlib-streams-loader\.js$/.test(id)) return
    if (!code.includes(ZIP_FETCH)) this.error('zip.js loads its program in another way now.')
    return { code: code.replace(ZIP_FETCH, "await Promise.reject(new Error('Not fetched'))"), map: null }
  },
}

/** Adds a service worker that stores the whole site, so it opens without a connection. */
let publicFolder = ''
/** Large and rarely needed, so these are only stored for offline use after the first time. */
const LATER = /heic\.worker/
const offline: Plugin = {
  name: 'offline',
  apply: 'build',
  enforce: 'post',
  configResolved: ({ publicDir }) => void (publicFolder = publicDir),
  generateBundle(_, bundle) {
    const template = readFileSync(new URL('./src/serviceWorker.js', import.meta.url), 'utf8')
    // The worker contains 7-Zip already, so the separate .wasm file is never used.
    const built = Object.keys(bundle).filter((file) => !/^index\.html$|\.wasm$/.test(file))
    const extra = readdirSync(publicFolder).sort()
    const isLater = (file: string) => {
      const part = bundle[file]!
      return part.type === 'chunk' && part.moduleIds.some((id) => LATER.test(id))
    }
    const later = built.filter(isLater)
    if (later.length !== 1) this.error('The program for .heic photos is not in a file of its own now.')
    const files = ['./', ...built.filter((file) => !isLater(file)), ...extra]
    // The names of files in `public/` never change, so without their contents here
    // a new icon would not reach people who visited before.
    const contents = [
      ...Object.values(bundle).map((file) => ('code' in file ? file.code : file.source)),
      ...extra.map((file) => readFileSync(join(publicFolder, file))),
    ]
    const hash = createHash('sha256')
    for (const content of contents) hash.update(content)
    const version = hash.digest('hex').slice(0, 12)
    this.emitFile({
      type: 'asset',
      fileName: 'sw.js',
      source: template
        .replace('__VERSION__', version)
        .replace("['__FILES__']", JSON.stringify(files))
        .replace("['__LATER__']", JSON.stringify(later)),
    })
  },
}

// https://vite.dev/config/
export default defineConfig({
  // Relative addresses, so the site also works in a subfolder such as GitHub Pages.
  base: './',
  // The notices come first, so they are stored for use without a connection too.
  plugins: [vue(), vueDevTools(), contentSecurityPolicy, zipWithoutFetch, notices.main, offline],
  worker: { plugins: () => [notices.worker] },
  build: {
    // The same versions as under "Browsers" in the README.
    target: ['chrome111', 'edge111', 'firefox115', 'safari16.4'],
    // The worker with 7-Zip is large, but only loads when it is needed.
    chunkSizeWarningLimit: 4000,
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
})
