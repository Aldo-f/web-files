<script setup lang="ts">
import { Eye, EyeOff } from '@lucide/vue'
import { computed, useTemplateRef } from 'vue'
import { t } from '@/i18n'

defineProps<{ id: string; describedby?: string; invalid?: boolean }>()
const value = defineModel<string>({ required: true })
const isShown = defineModel<boolean>('shown', { default: false })
const hasCapsLock = defineModel<boolean>('capsLock', { default: false })
const input = useTemplateRef('input')

/**
 * Browsers offer to save what is typed in a password field as the login of this site. The next
 * person on a shared PC could read it. So use a normal field that shows dots, when that works.
 */
const canMask = CSS.supports('-webkit-text-security', 'disc')
const isHidden = computed(() => !isShown.value)

function noticeCapsLock(event: KeyboardEvent) {
  // A browser that fills in the field sends a key without this function.
  hasCapsLock.value = !!event.getModifierState?.('CapsLock')
}

defineExpose({ input })
</script>

<template>
  <div class="typing">
    <input
      :id="id"
      ref="input"
      v-model="value"
      class="field"
      :class="{ masked: isHidden }"
      :type="isHidden && !canMask ? 'password' : 'text'"
      autocomplete="off"
      autocapitalize="none"
      autocorrect="off"
      autofocus
      spellcheck="false"
      writingsuggestions="false"
      :aria-invalid="invalid"
      :aria-describedby="describedby"
      @keydown="noticeCapsLock"
      @keyup="noticeCapsLock"
    />
    <!-- Pressing it leaves the cursor in the field. -->
    <button
      type="button"
      class="icon-button"
      :title="t.showPassword"
      :aria-label="t.showPassword"
      :aria-pressed="isShown"
      @mousedown.prevent
      @click="isShown = !isShown"
    >
      <component :is="isShown ? EyeOff : Eye" aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped>
.typing {
  position: relative;
}

.field {
  padding-inline-end: 2.5rem;
}

.masked {
  -webkit-text-security: disc;
}

.icon-button {
  position: absolute;
  inset-block: 0;
  inset-inline-end: 0;
}
</style>
