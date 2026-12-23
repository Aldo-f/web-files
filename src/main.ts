import './main.css'

import { createApp } from 'vue'
import App from './App.vue'

const root = document.querySelector('#app')!
const help = [...root.childNodes]
try {
  createApp(App).mount(root)
} finally {
  // Vue empties the page before it starts, and leaves it empty after an error.
  if (!root.childElementCount) root.append(...help)
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  // Without it the site still works, but only with a connection.
  navigator.serviceWorker.register('./sw.js').catch(() => {})
}
