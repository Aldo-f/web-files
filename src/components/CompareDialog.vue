<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef } from 'vue'
import { useFiles, type Side } from '@/composables/useFiles'
import { t } from '@/i18n'
import { isChecksumList, readChecksumList } from '@/lib/checksumList'
import { compareFolders, compareWithList, type ComparedFile, type CompareProgress, type Comparison } from '@/lib/compare'
import type { Entry } from '@/lib/folders'
import { explainError } from '@/lib/operations'
import DestinationDialog from './DestinationDialog.vue'
import FileName from './FileName'

/** More names than this make the page slow. The heading says how many there are. */
const MAX_SHOWN = 500

const props = defineProps<{ items: Entry[] }>()
const emit = defineEmits<{ close: [] }>()
const { here, inTrash, openSide, copyMissingFiles, saveChecksumList, notice } = useFiles()

const dialog = useTemplateRef('dialog')
const first = props.items[0]!
const isList = first.kind === 'file' && isChecksumList(first.name)
const isChoosing = ref(false)
const one = shallowRef<Side | null>(null)
const other = shallowRef<Side | null>(null)
const onlySizes = ref(false)
const progress = shallowRef<CompareProgress | null>(null)
const result = shallowRef<Comparison | null>(null)
/** A function, so the message follows the language. */
const problem = shallowRef<(() => string) | null>(null)
let controller = new AbortController()

const otherName = computed(() => other.value?.name ?? props.items[1]?.name ?? null)
const status = computed(() => {
  if (!progress.value) return ''
  const { files, total } = progress.value
  return total === null ? t.value.readingNames(files) : t.value.comparedOf(files, total)
})

const hasDifferences = computed(() => {
  const { onlyHere, onlyThere, different, unread } = result.value!
  return onlyHere.length + onlyThere.length + different.length + unread.length > 0
})
const summary = computed(() => {
  const { equal } = result.value!
  if (hasDifferences.value) return t.value.equalOf(equal, onlySizes.value)
  if (!equal) return t.value.nothingToCompare
  if (isList) return t.value.listCorrect(equal)
  return onlySizes.value ? t.value.allSameSize(equal) : t.value.allEqual(equal)
})

interface Group {
  title: string
  files: (ComparedFile & { reason?: string })[]
  /** Where these files can be copied to. */
  copyTo?: { from: Side; to: Side }
}
const groups = computed<Group[]>(() => {
  const { onlyHere, onlyThere, different, unread } = result.value!
  const [from, to] = [one.value, other.value]
  const copy = (source: Side | null, target: Side | null) =>
    source && target?.level && !inTrash.value ? { from: source, to: target } : undefined
  const sides: Group[] = isList
    ? [{ title: t.value.missingFromList, files: onlyThere }, { title: t.value.notInList, files: onlyHere }]
    : [
        { title: t.value.onlyIn(from!.name), files: onlyHere, copyTo: copy(from, to) },
        { title: t.value.onlyIn(to!.name), files: onlyThere, copyTo: copy(to, from) },
      ]
  return [...sides, { title: t.value.differentFiles, files: different }, { title: t.value.unreadFiles, files: unread }].filter(
    ({ files }) => files.length,
  )
})

/** Shows how far it is a few times per second, because small files go much faster. */
const SHOW_EVERY = 100
let shownAt = 0
function onProgress(next: CompareProgress) {
  if (performance.now() - shownAt < SHOW_EVERY) return
  shownAt = performance.now()
  progress.value = next
}

async function run(compare: (options: { signal: AbortSignal; onProgress: typeof onProgress }) => Promise<Comparison | null>) {
  controller = new AbortController()
  const { signal } = controller
  problem.value = null
  progress.value = { files: 0, total: null, name: '' }
  try {
    const found = await compare({ signal, onProgress })
    if (!signal.aborted) result.value = found
  } catch (error) {
    if (!signal.aborted) problem.value = () => explainError(error)
  } finally {
    if (!signal.aborted) progress.value = null
  }
}

const start = () =>
  run(async (options) => {
    one.value ??= await openSide(first)
    other.value ??= props.items[1] ? await openSide(props.items[1]) : null
    const [from, to] = [one.value, other.value]
    if (!from || !to) {
      // The message about an archive that can't be opened is behind this dialog.
      if (notice.value?.kind === 'problem') dialog.value?.close()
      return null
    }
    if ((await from.folder.contains(to.folder)) && (await to.folder.contains(from.folder))) {
      problem.value = () => t.value.sameFolder
      other.value = null
      return null
    }
    return compareFolders(from.folder, to.folder, { ...options, onlySizes: onlySizes.value })
  })

const checkList = () =>
  run(async (options) => {
    if (first.kind !== 'file' || !here.value) return null
    const list = await readChecksumList(await first.read(options.signal))
    if (list) return compareWithList(here.value, first.name, list, options)
    problem.value = () => t.value.noChecksumList
    return null
  })

function stop() {
  controller.abort()
  progress.value = null
  if (isList) dialog.value?.close()
}

function copy({ files, copyTo }: Group) {
  dialog.value?.close()
  copyMissingFiles(files, copyTo!.from, copyTo!.to)
}

function makeList() {
  dialog.value?.close()
  saveChecksumList(props.items)
}

function choose(side: Side) {
  problem.value = null
  other.value = side
}

onMounted(() => {
  dialog.value?.showModal()
  if (isList) checkList()
})
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <dialog ref="dialog" aria-labelledby="compare-title" @close="emit('close')">
    <h2 id="compare-title">{{ t.compareTitle(first.name) }}</h2>

    <template v-if="result">
      <div role="status">
        <p class="summary">{{ summary }}</p>
        <p class="help">{{ t.hiddenNotCompared }}</p>
      </div>
      <div v-if="groups.length" class="groups">
        <section v-for="group in groups" :key="group.title">
          <h3>{{ group.title }} ({{ group.files.length }})</h3>
          <ul>
            <li v-for="file in group.files.slice(0, MAX_SHOWN)" :key="file.path">
              <FileName :name="file.path" /><small v-if="file.reason"> {{ file.reason }}</small>
            </li>
            <li v-if="group.files.length > MAX_SHOWN">{{ t.andMore(group.files.length - MAX_SHOWN) }}</li>
          </ul>
          <button v-if="group.copyTo" type="button" class="button" @click="copy(group)">{{ t.copyMissingTo(group.copyTo.to.name) }}</button>
        </section>
      </div>
      <div class="dialog-actions">
        <button type="button" class="button primary" autofocus @click="dialog?.close()">{{ t.close }}</button>
      </div>
    </template>

    <form v-else @submit.prevent="start">
      <p class="help">{{ isList ? '' : t.compareHelp }}</p>
      <template v-if="!isList">
        <p id="compare-with" class="label">{{ t.compareWith }}</p>
        <p v-if="items[1]"><FileName :name="items[1].name" /></p>
        <button v-else type="button" class="button" aria-describedby="compare-with" :disabled="!!progress" @click="isChoosing = true">
          <FileName v-if="otherName" :name="otherName" /><template v-else>{{ t.chooseOther }}</template>
        </button>
        <label class="check"><input v-model="onlySizes" type="checkbox" :disabled="!!progress" aria-describedby="compare-sizes" />{{ t.onlyNamesAndSizes }}</label>
        <p id="compare-sizes" class="help">{{ t.onlyNamesHelp }}</p>
      </template>
      <p class="outcome" role="status">{{ status }}</p>
      <p class="problem" role="alert">{{ problem?.() }}</p>
      <div class="dialog-actions">
        <button v-if="!isList && !progress && !inTrash" type="button" class="button list" @click="makeList">{{ t.makeChecksumList }}</button>
        <button v-if="progress" type="button" class="button" @click="stop">{{ t.stop }}</button>
        <template v-else>
          <button type="button" class="button" @click="dialog?.close()">{{ t.cancel }}</button>
          <button v-if="!isList" class="button primary" :disabled="!otherName">{{ t.compare }}</button>
        </template>
      </div>
    </form>
  </dialog>
  <DestinationDialog
    v-if="isChoosing"
    :title="t.compareWith"
    :confirm="t.compareHere"
    :move="false"
    :outside="false"
    only-reads
    @read="choose"
    @close="isChoosing = false"
  />
</template>

<style scoped>
dialog {
  width: min(36rem, calc(100vw - 2rem));
}

.help {
  margin-block: 0.25rem;
  color: var(--muted);
}

.label {
  margin-block: 0.75rem 0.25rem;
}

.check {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-top: 0.75rem;
}

.summary {
  margin-top: 0.5rem;
  font-weight: 600;
}

.outcome,
.problem {
  min-height: 1.45em;
}

.problem {
  color: var(--danger);
}

.groups {
  max-height: 50vh;
  margin-top: 0.75rem;
  overflow: auto;
}

.groups section + section {
  margin-top: 1rem;
}

.groups h3 {
  font-size: 1rem;
}

.groups ul {
  margin-block: 0.25rem 0.5rem;
  overflow-wrap: anywhere;
}

.groups small {
  color: var(--muted);
}

.list {
  margin-inline-end: auto;
}
</style>
