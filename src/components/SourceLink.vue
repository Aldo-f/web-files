<script setup lang="ts">
import { CodeXml } from '@lucide/vue'
import { onBeforeUnmount, ref } from 'vue'
import { t } from '@/i18n'

const ADDRESS = 'https://github.com/KobeBrandt/web-files'

/** A kiosk has no tabs and no Back, so another page would hide the app for good. */
const fullScreen = window.matchMedia('(display-mode: fullscreen)')
const isFullScreen = ref(fullScreen.matches)
const update = () => (isFullScreen.value = fullScreen.matches)
fullScreen.addEventListener('change', update)
onBeforeUnmount(() => fullScreen.removeEventListener('change', update))

const copied = ref(false)

async function copy() {
  // The address is on screen too, for when the browser doesn't allow this.
  copied.value = await navigator.clipboard.writeText(ADDRESS).then(
    () => true,
    () => false,
  )
}
</script>

<template>
  <div v-if="isFullScreen" class="source">
    <p>{{ t.sourceCode }}: <span class="address">{{ ADDRESS }}</span></p>
    <button type="button" class="button" @click="copy">
      <span aria-live="polite">{{ copied ? t.addressCopied : t.copyAddress }}</span>
    </button>
  </div>
  <!-- A new tab, so unsaved edits stay open. -->
  <a v-else :href="ADDRESS" target="_blank" rel="noopener">
    <CodeXml aria-hidden="true" />{{ t.sourceCode }}
  </a>
</template>

<style scoped>
.source {
  display: grid;
  justify-items: start;
  gap: 0.5rem;
}

.address {
  overflow-wrap: anywhere;
  user-select: all;
}

a {
  display: inline-flex;
  align-items: center;
  justify-self: start;
  gap: 0.5rem;
  min-height: 1.5rem;
  color: inherit;
  text-underline-offset: 0.2em;
}

a:hover {
  color: var(--text);
}

a svg {
  flex: none;
  width: 1.125rem;
}
</style>
