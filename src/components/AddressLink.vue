<script setup lang="ts">
import { onBeforeUnmount, ref, useId } from 'vue'
import { t } from '@/i18n'

const props = defineProps<{ address: string; label: string }>()
const id = useId()

/** A kiosk has no tabs and no Back, so another page would hide the app for good. */
const fullScreen = window.matchMedia('(display-mode: fullscreen)')
const isFullScreen = ref(fullScreen.matches)
const update = () => (isFullScreen.value = fullScreen.matches)
fullScreen.addEventListener('change', update)
onBeforeUnmount(() => fullScreen.removeEventListener('change', update))

const copied = ref(false)

async function copy() {
  // The address is on screen too, for when the browser doesn't allow this.
  copied.value = await navigator.clipboard.writeText(props.address).then(
    () => true,
    () => false,
  )
}
</script>

<template>
  <div v-if="isFullScreen" class="full-screen">
    <p><span :id="`${id}-label`">{{ label }}</span>{{ t.colon }}<span class="address">{{ address }}</span></p>
    <button type="button" class="button" :aria-labelledby="`${id}-copy ${id}-label`" @click="copy">
      <span :id="`${id}-copy`" aria-live="polite">{{ copied ? t.addressCopied : t.copyAddress }}</span>
    </button>
  </div>
  <!-- A new tab, so unsaved edits stay open. -->
  <a v-else :href="address" target="_blank" rel="noopener">
    <slot />{{ label }}
  </a>
</template>

<style scoped>
.full-screen {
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

a :deep(svg) {
  flex: none;
  width: 1.125rem;
}
</style>
