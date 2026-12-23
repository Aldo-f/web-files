<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef } from 'vue'
import { t } from '@/i18n'
import { explainError } from '@/lib/operations'
import { openPages, type PdfPages } from '@/lib/pdfPages'
import PdfPage from './PdfPage.vue'

/** Drawings are made in steps of this many pixels, so a small change of the window doesn't draw everything again. */
const STEP = 200
const MAX_WIDTH = 2000

const props = defineProps<{ file: File }>()

const list = useTemplateRef('list')
const pdf = shallowRef<PdfPages | null>(null)
const width = ref(STEP)
/** A function, so the message follows the language. */
const problem = shallowRef<(() => string) | null>(null)
let active = true

const observer = new ResizeObserver(() => {
  const pixels = list.value!.clientWidth * window.devicePixelRatio
  // Without a width, the pane is hidden.
  if (pixels) width.value = Math.min(Math.ceil(pixels / STEP) * STEP, MAX_WIDTH)
})

onMounted(async () => {
  observer.observe(list.value!)
  try {
    const opened = await openPages(props.file)
    if (!active) return opened.close()
    pdf.value = opened
  } catch (error) {
    problem.value = () => explainError(error)
  }
})
onBeforeUnmount(() => {
  active = false
  observer.disconnect()
  pdf.value?.close()
})
</script>

<template>
  <p v-if="problem" class="problem" role="alert">{{ problem() }}</p>
  <p v-else-if="!pdf" class="help" role="status">{{ t.loadingPreview }}</p>
  <div ref="list" class="pages" tabindex="0" role="group" :aria-label="t.pages">
    <template v-if="pdf">
      <PdfPage v-for="number in pdf.count" :key="number" class="sheet" large :pages="pdf" :index="number - 1" :turn="0" :width="width" :stamps="[]" :label="t.page(number)" />
    </template>
  </div>
</template>

<style scoped>
.help,
.problem {
  padding: 0 1rem 0.75rem;
  color: var(--muted);
}

.problem {
  color: var(--danger);
}

.pages {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 1rem;
  min-height: 8rem;
  padding: 0.25rem 1rem 1rem;
  overflow: auto;
}

.sheet {
  flex: none;
  width: 100%;
}
</style>
