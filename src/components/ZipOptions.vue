<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useTemplateRef, watch } from 'vue'
import type { ZipChoices } from '@/composables/useDialogs'
import { t } from '@/i18n'
import FileName from './FileName'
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

// --- Parts ---------------------------------------------------------------

/** Mail services count this way or in steps of 1024, so the smaller one always fits. */
const MEGABYTE = 1_000_000
const LIMITS = [10, 20, 25]
/** A mail holds files as text, which takes a third more. */
const MAIL_PART = 0.73
const MAX_NAMED = 5

const limit = ref<number | 'none' | 'other'>('none')
const other = ref<number | ''>('')
const isForMail = ref(false)
const sizes = shallowRef<{ name: string; size: number }[] | null>(null)

const partSize = computed(() => {
  if (limit.value === 'none') return null
  const megabytes = Number(limit.value === 'other' ? other.value : limit.value)
  return megabytes >= 1 ? Math.floor(megabytes * MEGABYTE * (isForMail.value ? MAIL_PART : 1)) : 0
})
const tooLarge = computed(() => (sizes.value ?? []).filter(({ size }) => partSize.value && size > partSize.value))

watch([partSize, sizes], () => {
  choices.value.partSize = partSize.value && !sizes.value ? 0 : partSize.value
})
watch(limit, async () => {
  sizes.value ??= await choices.value.loadSizes().catch(() => [])
})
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

    <label class="label" for="zip-parts">{{ t.partsOfAtMost }}</label>
    <select id="zip-parts" v-model="limit" class="field">
      <option value="none">{{ t.noLimit }}</option>
      <option v-for="size in LIMITS" :key="size" :value="size">{{ size }} {{ t.sizeUnits[2] }}</option>
      <option value="other">{{ t.otherSize }}</option>
    </select>
    <template v-if="limit !== 'none'">
      <template v-if="limit === 'other'">
        <label class="label" for="zip-part-size">{{ t.sizeInMegabytes }}</label>
        <input id="zip-part-size" v-model="other" class="field" type="number" min="1" step="any" autocomplete="off" />
      </template>
      <label class="check mail"><input v-model="isForMail" type="checkbox" />{{ t.forMail }}</label>
    </template>
    <div role="status">
      <p v-if="limit !== 'none' && !sizes" class="help">{{ t.checkingSizes }}</p>
      <template v-if="tooLarge.length">
        <p class="help">{{ t.tooLargeForPart }}</p>
        <ul class="large">
          <li v-for="({ name }, index) in tooLarge.slice(0, MAX_NAMED)" :key="index"><FileName :name="name" /></li>
          <li v-if="tooLarge.length > MAX_NAMED">{{ t.andMore(tooLarge.length - MAX_NAMED) }}</li>
        </ul>
      </template>
    </div>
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

.mail {
  margin-top: 0.75rem;
}

.large {
  overflow-wrap: anywhere;
}

.caps {
  color: var(--danger);
}

.help {
  margin-top: 0.25rem;
  color: var(--muted);
}
</style>
