<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useFiles } from '@/composables/useFiles'
import { choosePdfPassword } from '@/composables/usePdfPassword'
import { mayBreakSignature } from '@/composables/useSignatureQuestion'
import { locale, t } from '@/i18n'
import { formatSize, splitName, withEnding } from '@/lib/names'
import { explainError } from '@/lib/operations'
import { isWorthwhile, makeSmaller, STRENGTHS, type SmallerPdf } from '@/lib/pdfSmaller'

const props = defineProps<{ file: File }>()
const emit = defineEmits<{ close: [] }>()

const { savePdfCopy } = useFiles()
const dialog = useTemplateRef('dialog')
const strength = ref<keyof typeof STRENGTHS>('reading')
const result = shallowRef<SmallerPdf | null>(null)
const progress = shallowRef<{ done: number; total: number } | null>(null)
/** A function, so the message follows the language. */
const problem = shallowRef<(() => string) | null>(null)
const saving = ref(false)
let controller = new AbortController()

const isUseful = computed(() => !!result.value && isWorthwhile(props.file.size, result.value.file.size))
const outcome = computed(() => {
  if (!result.value) return t.value.makingSmaller
  const [before, after] = [props.file.size, result.value.file.size]
  if (!isUseful.value) return t.value.smallerLittle
  // Rounded down, because 100% would mean that nothing is left.
  const part = Math.floor((1 - after / before) * 100) / 100
  return t.value.smallerResult(formatSize(before), formatSize(after), part.toLocaleString(locale.value, { style: 'percent' }))
})

async function start() {
  controller.abort()
  controller = new AbortController()
  const { signal } = controller
  result.value = progress.value = problem.value = null
  try {
    const made = await makeSmaller(props.file, {
      ...STRENGTHS[strength.value],
      signal,
      onProgress: (done, total) => {
        if (!signal.aborted) progress.value = { done, total }
      },
    })
    if (!signal.aborted) result.value = made
  } catch (error) {
    if (!signal.aborted) problem.value = () => explainError(error)
  }
}

async function save() {
  const { file, signed } = result.value!
  if (signed && !(await mayBreakSignature())) return
  const protect = await choosePdfPassword(props.file)
  if (!protect) return
  const suggestion = withEnding(splitName(props.file.name).base, ` - ${t.value.smallerName}.pdf`)
  saving.value = true
  const isSaved = await savePdfCopy(suggestion, async (name) => new File([file], name, { type: file.type }), protect, t.value.saveAsNewPdf)
  saving.value = false
  if (isSaved) dialog.value?.close()
}

watch(strength, start)
onMounted(() => {
  dialog.value?.showModal()
  start()
})
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <dialog ref="dialog" aria-labelledby="smaller-title" aria-describedby="smaller-help" @close="emit('close')">
    <form @submit.prevent="save">
      <h2 id="smaller-title">{{ t.makeSmaller }}</h2>
      <p id="smaller-help" class="help">{{ t.smallerHelp }}</p>
      <label for="smaller-use">{{ t.smallerUse }}</label>
      <select id="smaller-use" v-model="strength" class="field" :disabled="saving">
        <option value="reading">{{ t.smallerReading }}</option>
        <option value="printing">{{ t.smallerPrinting }}</option>
      </select>
      <div class="outcome">
        <p v-if="problem" class="problem" role="alert">{{ problem() }}</p>
        <template v-else>
          <p role="status">{{ outcome }}</p>
          <p v-if="!result && progress" class="help">{{ t.pictureOf(progress.done + 1, progress.total) }}</p>
        </template>
      </div>
      <div class="dialog-actions">
        <button type="button" class="button" @click="dialog?.close()">{{ t.cancel }}</button>
        <button class="button primary" :disabled="!isUseful || saving">{{ t.save }}</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
.help {
  margin-block: 0.5rem;
  color: var(--muted);
}

label {
  display: block;
  margin-block: 0.75rem 0.25rem;
}

/* The buttons stay in place while the text changes. */
.outcome {
  min-height: 4.5rem;
  margin-top: 0.75rem;
}

.problem {
  color: var(--danger);
}
</style>
