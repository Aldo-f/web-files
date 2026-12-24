<script setup lang="ts">
import { ArrowLeft, Save } from '@lucide/vue'
import { onBeforeUnmount, onMounted, shallowRef, useTemplateRef } from 'vue'
import { t } from '@/i18n'
import { giveFocus } from '@/lib/focus'
import { formatPages } from '@/lib/pdf'
import type { BlackedOut } from '@/lib/pdfBlackOut'
import { openPages, type PdfPages } from '@/lib/pdfPages'
import PdfPage from './PdfPage.vue'

const DRAW_WIDTH = 1400

/** `replaces` tells whether the result can also take the place of the original. */
const props = defineProps<{ result: BlackedOut; replaces: boolean; saving: boolean }>()
const emit = defineEmits<{ copy: []; replace: []; back: []; error: [error: unknown] }>()

const pdf = shallowRef<PdfPages | null>(null)
const title = useTemplateRef('title')
let active = true

onMounted(async () => {
  giveFocus(() => title.value)
  try {
    const opened = await openPages(props.result.file)
    if (active) pdf.value = opened
    else opened.close()
  } catch (error) {
    emit('error', error)
  }
})
onBeforeUnmount(() => {
  active = false
  pdf.value?.close()
})
</script>

<template>
  <div class="result">
    <h3 ref="title" tabindex="-1">{{ t.blackedOut }}</h3>
    <p>{{ t.blackedOutHelp(formatPages(result.replaced)) }}</p>
    <p v-if="result.repeated.length" class="problem">{{ t.blackedOutRepeated(formatPages(result.repeated)) }}</p>
    <p v-if="result.pictures.length" class="problem">{{ t.blackedOutPictures(formatPages(result.pictures)) }}</p>
    <p v-if="result.incomplete.length" class="problem">{{ t.blackedOutIncomplete(formatPages(result.incomplete)) }}</p>
    <p>{{ t.blackedOutCopy }}</p>
    <div class="actions">
      <button type="button" class="button primary" :disabled="saving" @click="emit('copy')"><Save aria-hidden="true" />{{ t.saveAsNewPdf }}</button>
      <button v-if="replaces" type="button" class="button" :disabled="saving" @click="emit('replace')">{{ t.replaceOriginal }}</button>
      <button type="button" class="button" @click="emit('back')"><ArrowLeft aria-hidden="true" />{{ t.backToEditing }}</button>
    </div>
    <template v-if="pdf">
      <PdfPage v-for="index in result.replaced" :key="index" :pages="pdf" :index="index" :turn="0" :width="DRAW_WIDTH" :stamps="[]" :label="t.page(index + 1)" large />
    </template>
  </div>
</template>

<style scoped>
.result {
  display: grid;
  align-content: start;
  gap: 0.75rem;
  padding: 0 1rem 1rem;
}

h3 {
  margin: 0;
}

.problem {
  color: var(--danger);
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}
</style>
