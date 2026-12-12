import { fileURLToPath, URL } from 'node:url'

import vue from '@vitejs/plugin-vue'
import { defineConfig, type Plugin } from 'vite'
import vueDevTools from 'vite-plugin-vue-devtools'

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
          "script-src 'self'",
          "style-src 'self'",
          "img-src 'self' blob:",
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

// https://vite.dev/config/
export default defineConfig({
  // Relative addresses, so the site also works in a subfolder such as GitHub Pages.
  base: './',
  plugins: [vue(), vueDevTools(), contentSecurityPolicy],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
})
