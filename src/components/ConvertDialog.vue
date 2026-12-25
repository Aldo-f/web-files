<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { useFiles } from '@/composables/useFiles'
import { t } from '@/i18n'
import { type ConvertChoices, type Converted, ConvertError, canWrite, convertPicture, type PictureType } from '@/lib/convert'
import type { FileEntry } from '@/lib/folders'
import { formatSize } from '@/lib/names'
import { explainError } from '@/lib/operations'
import FileName from './FileName'

const props = defineProps<{ items: FileEntry[] }>()
const emit = defineEmits<{ close: [] }>()

const { convertPictures } = useFiles()
const dialog = useTemplateRef('dialog')

const FORMATS: { type: PictureType; name: string }[] = [
  { type: 'image/jpeg', name: 'JPG' },
  { type: 'image/png', name: 'PNG' },
  { type: 'image/webp', name: 'WebP' },
]
const formats = FORMATS.filter((format) => canWrite(format.type))
const QUALITIES = { high: 0.92, normal: 0.8, low: 0.6 }
/** Some forms count 1000 for each step and others 1024. The smallest one is right for both. */
const MEGABYTE = 1_000_000
const SMALLEST = 0.01
/** Long enough to type a number. */
const PAUSE = 400

const type = ref<PictureType>('image/jpeg')
const side = ref<number | ''>('')
const way = ref<'quality' | 'size'>('quality')
const quality = ref<keyof typeof QUALITIES>('normal')
const megabytes = ref<number | ''>(2)

const isSideGood = computed(() => side.value === '' || (Number.isInteger(side.value) && side.value >= 1))
const isSizeGood = computed(() => way.value === 'quality' || Number(megabytes.value) >= SMALLEST)
const choices = computed<ConvertChoices | null>(() =>
  isSideGood.value && isSizeGood.value
    ? {
        type: type.value,
        maxSide: side.value === '' ? null : side.value,
        quality: QUALITIES[quality.value],
        maxBytes: way.value === 'size' ? Number(megabytes.value) * MEGABYTE : null,
      }
    : null,
)

const total = computed(() => props.items.reduce((sum, { size }) => sum + (size ?? 0), 0))
const first = computed(() => props.items[0]!)
/** The first picture with the present choices, so the new size is known before anything is made. */
const example = ref<{ before: number; after: Converted } | null>(null)
const problem = ref('')
let running: AbortController | undefined
let pause: ReturnType<typeof setTimeout> | undefined

async function tryFirst(wanted: ConvertChoices) {
  const { signal } = (running = new AbortController())
  try {
    const file = await first.value.read(signal)
    const after = await convertPicture({ ...wanted, file }, signal)
    if (!signal.aborted) example.value = { before: file.size, after }
  } catch (error) {
    if (signal.aborted) return
    problem.value = error instanceof ConvertError ? t.value.convertProblems[error.problem] : explainError(error)
  }
}

function stop() {
  clearTimeout(pause)
  running?.abort()
}

watch(choices, (wanted) => {
  stop()
  example.value = null
  problem.value = ''
  if (wanted) pause = setTimeout(tryFirst, PAUSE, wanted)
}, { immediate: true })
onBeforeUnmount(stop)

function submit() {
  if (!choices.value) return
  const wanted = choices.value
  dialog.value?.close()
  convertPictures(props.items, wanted)
}

onMounted(() => dialog.value?.showModal())
</script>

<template>
  <dialog ref="dialog" aria-labelledby="convert-title" @close="emit('close')">
    <form novalidate @submit.prevent="submit">
      <h2 id="convert-title">{{ t.convertPictures }}</h2>
      <p>{{ items.length === 1 ? '' : t.picturesTogether(items.length, formatSize(total)) }}</p>

      <div class="fields">
        <label>
          {{ t.format }}
          <select v-model="type" class="field" autofocus>
            <option v-for="format in formats" :key="format.type" :value="format.type">{{ format.name }}</option>
          </select>
        </label>
        <label>
          {{ t.longestSide }}
          <input v-model.number="side" class="field" type="number" min="1" step="1" :placeholder="t.asItIs" :aria-invalid="!isSideGood" />
        </label>
      </div>

      <fieldset>
        <legend>{{ t.fileSize }}</legend>
        <div class="way">
          <label><input v-model="way" type="radio" name="convert-way" value="quality" />{{ t.byQuality }}</label>
          <select v-model="quality" class="field" :aria-label="t.quality" :disabled="way !== 'quality' || type === 'image/png'">
            <option v-for="(_, name) in QUALITIES" :key="name" :value="name">{{ t.qualities[name] }}</option>
          </select>
        </div>
        <div class="way">
          <label><input v-model="way" type="radio" name="convert-way" value="size" />{{ t.atMost }}</label>
          <input
            v-model.number="megabytes"
            class="field"
            type="number"
            :min="SMALLEST"
            step="any"
            :aria-label="t.megabytes"
            :disabled="way !== 'size'"
            :aria-invalid="!isSizeGood"
          />
          <span aria-hidden="true">MB</span>
        </div>
      </fieldset>

      <div class="example">
        <strong><FileName :name="first.name" /></strong>
        <p role="status">
          <template v-if="example">
            {{ t.sizeBecomes(formatSize(example.before), formatSize(example.after.blob.size)) }}
            {{ t.pixels(example.after.width, example.after.height) }}
          </template>
          <template v-else-if="problem">{{ problem }}</template>
          <template v-else-if="choices">{{ t.calculatingSize }}</template>
        </p>
      </div>
      <p class="help">{{ t.convertHelp }} {{ type === 'image/jpeg' ? t.becomesWhite : '' }}</p>

      <div class="dialog-actions">
        <button type="button" class="button" @click="dialog?.close()">{{ t.cancel }}</button>
        <button class="button primary" :disabled="!choices || (items.length === 1 && !!problem)">{{ t.makeCopies(items.length) }}</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
dialog {
  width: min(32rem, calc(100vw - 2rem));
}

.fields {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-top: 0.5rem;
}

.fields label {
  flex: 1 1 11rem;
}

.fields .field {
  display: block;
  width: 100%;
  margin-top: 0.25rem;
}

fieldset {
  margin: 0.75rem 0;
  padding: 0;
  border: 0;
}

.way {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  min-height: 2.75rem;
}

.way label {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-width: 9rem;
}

.way [type='radio'] {
  width: 1.125rem;
  height: 1.125rem;
  margin: 0;
  accent-color: var(--accent);
}

.way .field {
  width: 8rem;
}

.example {
  padding: 0.625rem;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  overflow-wrap: anywhere;
}

.example p {
  min-height: 1.45em;
}

.help {
  margin-top: 0.5rem;
  color: var(--muted);
}
</style>
