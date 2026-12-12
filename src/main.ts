import './main.css'

import { createApp } from 'vue'
import App from './App.vue'

createApp(App).mount('#app')

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  // Without it the site still works, but only with a connection.
  navigator.serviceWorker.register('./sw.js').catch(() => {})
}
