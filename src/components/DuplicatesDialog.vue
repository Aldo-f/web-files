<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef } from 'vue'
import { useFiles } from '@/composables/useFiles'
import { t } from '@/i18n'
import type { CompareProgress } from '@/lib/compare'
import { deletable, findDuplicates, type CopyGroup, type Duplicates, type FoundCopy } from '@/lib/duplicates'
import { formatDate, formatSize } from '@/lib/names'
import { explainError } from '@/lib/operations'
import FileName from './FileName'

/** More groups than this make the page slow. The first ones take the most space. */
const MAX_SHOWN = 200
const SHOW_EVERY = 100

const emit = defineEmits<{ close: [] }>()
const { here, canRemoveCopies, removeCopies } = useFiles()

const dialog = useTemplateRef('dialog')
const progress = shallowRef<CompareProgress | null>(null)
const result = shallowRef<Duplicates | null>(null)
const chosen = shallowRef<ReadonlySet<FoundCopy>>(new Set())
/** A function, so the message follows the language. */
const problem = shallowRef<(() => string) | null>(null)
const isStopped = ref(false)
const controller = new AbortController()

const shown = computed(() => result.value?.groups.slice(0, MAX_SHOWN) ?? [])
const hidden = computed(() => (result.value?.groups.length ?? 0) - shown.value.length)
const toDelete = computed(() => deletable(shown.value, chosen.value))
const sizeOf = (copies: FoundCopy[]) => formatSize(copies.reduce((sum, { entry }) => sum + (entry.size ?? 0), 0))

const status = computed(() => {
  if (isStopped.value) return t.value.stopped
  if (!result.value) {
    if (!progress.value) return t.value.searchingDuplicates
    const { files, total } = progress.value
    return total === null ? t.value.readingNames(files) : t.value.comparedOf(files, total)
  }
  const { groups } = result.value
  if (!groups.length) return t.value.noDuplicates
  const extra = groups.flatMap(({ copies }) => copies.slice(1))
  return t.value.duplicatesFound(extra.length, sizeOf(extra))
})

/** The last one that isn't ticked has to stay. */
const mustStay = ({ copies }: CopyGroup, copy: FoundCopy) =>
  !chosen.value.has(copy) && copies.every((other) => other === copy || chosen.value.has(other))

function toggle(copy: FoundCopy) {
  const next = new Set(chosen.value)
  if (!next.delete(copy)) next.add(copy)
  chosen.value = next
}

let shownAt = 0
function onProgress(next: CompareProgress) {
  if (performance.now() - shownAt < SHOW_EVERY) return
  shownAt = performance.now()
  progress.value = next
}

async function search() {
  const { signal } = controller
  try {
    const found = await findDuplicates(here.value!, { signal, onProgress })
    if (signal.aborted) return
    chosen.value = new Set(canRemoveCopies.value ? found.groups.flatMap(({ copies }) => copies.slice(1)) : [])
    result.value = found
  } catch (error) {
    if (!signal.aborted) problem.value = () => explainError(error)
  }
}

function stop() {
  controller.abort()
  isStopped.value = true
}

function submit() {
  const copies = toDelete.value
  dialog.value?.close()
  removeCopies(copies)
}

onMounted(() => {
  dialog.value?.showModal()
  search()
})
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <dialog ref="dialog" aria-labelledby="duplicates-title" @close="emit('close')">
    <form @submit.prevent="submit">
      <h2 id="duplicates-title">{{ t.findDuplicates }}</h2>
      <p v-if="problem" class="problem" role="alert">{{ problem() }}</p>
      <p v-else class="summary" role="status">{{ status }} {{ result?.skipped ? t.duplicatesSkipped(result.skipped) : '' }}</p>
      <template v-if="shown.length">
        <p class="help">{{ canRemoveCopies ? t.duplicatesHelp : t.duplicatesOnlyShown }}</p>
        <div class="groups">
          <fieldset v-for="(group, index) in shown" :key="index">
            <legend>{{ t.sameContents(group.copies.length, formatSize(group.size)) }}</legend>
            <component :is="canRemoveCopies ? 'label' : 'p'" v-for="copy in group.copies" :key="copy.path" class="copy">
              <input
                v-if="canRemoveCopies"
                type="checkbox"
                :checked="chosen.has(copy)"
                :disabled="mustStay(group, copy)"
                @change="toggle(copy)"
              />
              <span class="name"><FileName :name="copy.path" /></span>
              <small v-if="copy.entry.modified">{{ formatDate(copy.entry.modified) }}</small>
            </component>
          </fieldset>
          <p v-if="hidden" class="help">{{ t.andMore(hidden) }}</p>
        </div>
      </template>
      <div class="dialog-actions">
        <button v-if="!result && !isStopped && !problem" type="button" class="button" @click="stop">{{ t.stop }}</button>
        <button v-else type="button" class="button" @click="dialog?.close()">{{ t.close }}</button>
        <button v-if="shown.length && canRemoveCopies" class="button danger" :disabled="!toDelete.length">
          {{ t.deleteCopies(toDelete.length, sizeOf(toDelete)) }}
        </button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
dialog {
  width: min(40rem, calc(100vw - 2rem));
}

.summary {
  margin-top: 0.5rem;
}

.help {
  margin-block: 0.25rem;
  color: var(--muted);
}

.problem {
  color: var(--danger);
}

.groups {
  max-height: 50vh;
  margin-top: 0.75rem;
  overflow: auto;
}

fieldset {
  min-width: 0;
  margin: 0 0 0.75rem;
  padding: 0;
  border: 0;
}

legend {
  font-weight: 600;
}

.copy {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 2rem;
}

.name {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

small {
  color: var(--muted);
}
</style>
