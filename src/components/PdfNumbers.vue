<script setup lang="ts">
import { onMounted, ref, useTemplateRef, watch } from 'vue'
import { t } from '@/i18n'
import { unsupportedCharacters } from '@/lib/pdf'
import type { Numbering, NumberPlace } from '@/lib/pdfAdd'

/** The pages above show the result right away. */
const numbering = defineModel<Numbering | null>({ required: true })
const emit = defineEmits<{ close: [] }>()

const MAX_FIRST = 99_999
const PLACES: Record<NumberPlace, 'numbersBottom' | 'numbersBottomRight' | 'numbersTopRight'> = {
  bottom: 'numbersBottom',
  bottomRight: 'numbersBottomRight',
  topRight: 'numbersTopRight',
}
const wrong = ref('')
const field = useTemplateRef('field')

const change = (part: Partial<Numbering>) => (numbering.value = { ...numbering.value!, ...part })

function setFirst(event: Event) {
  const input = event.target as HTMLInputElement
  const first = Math.min(Math.max(Math.round(Number(input.value)) || 0, 0), MAX_FIRST)
  input.value = String(first)
  change({ first })
}

onMounted(() => {
  numbering.value ??= { place: 'bottom', first: 1, withTotal: false, text: '' }
  field.value?.focus()
})
watch(() => numbering.value?.text ?? '', async (text, _, onCleanup) => {
  let stopped = false
  onCleanup(() => (stopped = true))
  const found = text ? await unsupportedCharacters(text) : []
  if (!stopped) wrong.value = found.join(' ')
}, { immediate: true })
</script>

<template>
  <div v-if="numbering" class="numbers" role="group" :aria-label="t.pageNumbers">
    <label>
      {{ t.numbersPlace }}
      <select ref="field" class="field" :value="numbering.place ?? ''" @change="change({ place: (($event.target as HTMLSelectElement).value || null) as NumberPlace | null })">
        <option v-for="(label, place) in PLACES" :key="place" :value="place">{{ t[label] }}</option>
        <option value="">{{ t.numbersNone }}</option>
      </select>
    </label>
    <label>
      {{ t.numbersFirst }}
      <input class="field" type="number" min="0" :max="MAX_FIRST" :value="numbering.first" :disabled="!numbering.place" @change="setFirst" />
    </label>
    <label>
      {{ t.numbersStyle }}
      <select class="field" :value="String(numbering.withTotal)" :disabled="!numbering.place" @change="change({ withTotal: ($event.target as HTMLSelectElement).value === 'true' })">
        <option value="false">1</option>
        <option value="true">1 / 12</option>
      </select>
    </label>
    <label class="wide">
      {{ t.numbersText }}
      <input class="field" autocomplete="off" maxlength="80" :value="numbering.text" @input="change({ text: ($event.target as HTMLInputElement).value })" />
    </label>
    <p v-if="wrong" class="problem" role="alert">{{ t.unsupportedCharacters(wrong) }}</p>
    <p>{{ t.numbersHelp }}</p>
    <button type="button" class="button" @click="numbering = null; emit('close')">{{ t.numbersRemove }}</button>
  </div>
</template>

<style scoped>
.numbers {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.5rem;
  padding: 0.625rem 1rem;
  border-block-start: 1px solid var(--line);
}

label {
  flex: 1 1 8rem;
}

.wide {
  flex-basis: 14rem;
}

p {
  flex: 1 1 14rem;
  color: var(--muted);
}

.problem {
  flex-basis: 100%;
  color: var(--danger);
}
</style>
