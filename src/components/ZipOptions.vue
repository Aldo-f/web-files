<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef } from 'vue'
import type { ZipChoices } from '@/composables/useDialogs'
import { t } from '@/i18n'
import PasswordField from './PasswordField.vue'

const choices = defineModel<ZipChoices>({ required: true })
const field = useTemplateRef('field')
const hasCapsLock = ref(false)

const opensInExplorer = computed(() => choices.value.password === choices.value.explorerPassword)
const help = computed(() =>
  [t.value.passwordHelp, !opensInExplorer.value && t.value.withPassword].filter(Boolean).join(' '),
)

async function toggled() {
  await nextTick()
  field.value?.input?.focus()
}
</script>

<template>
  <div class="options">
    <label class="check">
      <input v-model="choices.isProtected" type="checkbox" @change="toggled" />{{ t.protectWithPassword }}
    </label>
    <template v-if="choices.isProtected">
      <label class="label" for="zip-password">{{ t.password }}</label>
      <PasswordField id="zip-password" ref="field" v-model="choices.password" v-model:caps-lock="hasCapsLock" describedby="zip-password-help" />
      <p class="caps" role="status">{{ hasCapsLock ? t.capsLock : '' }}</p>
      <p id="zip-password-help" class="help">{{ help }}</p>
    </template>
  </div>
</template>

<style scoped>
.options {
  margin-top: 0.5rem;
}

.check {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.label {
  display: block;
  margin-block: 0.75rem 0.25rem;
}

.caps {
  color: var(--danger);
}

.help {
  margin-top: 0.25rem;
  color: var(--muted);
}
</style>
