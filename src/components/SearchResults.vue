<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useFiles } from '@/composables/useFiles'
import { useListOrder } from '@/composables/useListOrder'
import { t } from '@/i18n'
import { nameRisk } from '@/lib/risk'
import { searchFiles, type SearchResult, type Skipped } from '@/lib/search'
import EntryIcon from './EntryIcon.vue'
import FileName from './FileName'
import RiskIcon from './RiskIcon.vue'
import TypeLabel from './TypeLabel.vue'

const MAX_RESULTS = 300
/** Waits for a pause in typing, because searching reads folders and zips. */
const DELAY = 300

const props = defineProps<{ search: string; below: boolean; inside: boolean; refreshes: number }>()
const { path, job, openResult } = useFiles()
const { filters } = useListOrder()

const results = shallowRef<SearchResult[]>([])
const searching = ref(false)
const isStopped = ref(false)
type Counts = Partial<Record<Skipped, number>>
/** What could not be searched. */
const skipped = ref<Counts>({})

/** A finished job can have renamed, deleted or added something. */
const jobsDone = ref(0)
watch(job, (running) => {
  if (!running) jobsDone.value++
})

let running: AbortController | undefined

// Not for every new list of files: that also changes when a result is opened or the tab gets
// focus, and searching reads every folder and zip again.
watch(
  [() => props.search, () => props.refreshes, jobsDone, () => props.below, () => props.inside, () => ({ ...filters.value })] as const,
  async ([search, refreshes, jobs, below, inside, chosen], [searchBefore, refreshesBefore, jobsBefore], onCleanup) => {
    const controller = new AbortController()
    running = controller
    onCleanup(() => controller.abort())
    const { signal } = controller
    searching.value = true
    isStopped.value = false
    const isSame = search === searchBefore && (refreshes !== refreshesBefore || jobs !== jobsBefore)
    if (!isSame) {
      await new Promise((resolve) => setTimeout(resolve, DELAY))
      if (signal.aborted) return
      results.value = []
    }
    const left: Counts = {}
    skipped.value = {}
    const onSkipped = (what: Skipped) => void (left[what] = (left[what] ?? 0) + 1)
    // The same search keeps its old results on screen until there are new ones.
    let found: SearchResult[] = []
    for await (const result of searchFiles(path.value, search, signal, { below, inside, filters: chosen, onSkipped })) {
      if (signal.aborted) return
      found = [...found, result]
      results.value = found
      if (found.length >= MAX_RESULTS) break
    }
    if (signal.aborted) return
    skipped.value = left
    results.value = found
    searching.value = false
  },
  { immediate: true },
)
onBeforeUnmount(() => (results.value = []))

const summary = useTemplateRef('summary')

/** Keeps what was found so far. */
async function stop() {
  running?.abort()
  searching.value = false
  isStopped.value = true
  await nextTick()
  // The button is gone.
  summary.value?.focus()
}

const summaryText = computed(() => {
  const count = results.value.length
  if (searching.value) return t.value.searching
  if (isStopped.value) return t.value.searchStopped(count)
  return count >= MAX_RESULTS ? t.value.tooManyResults(MAX_RESULTS) : t.value.resultCount(count)
})
const notes = computed(() => {
  if (searching.value) return []
  const { folder, scan, large, kind, unreadable } = skipped.value
  return [
    folder && t.value.searchSkipped(folder),
    scan && t.value.scansSkipped(scan),
    large && t.value.largeSkipped(large),
    unreadable && t.value.unreadableSkipped(unreadable),
    kind && t.value.kindsSkipped(kind),
  ].filter((note) => !!note)
})

/** The folders between here and the result. */
const placeOf = ({ levels }: SearchResult) =>
  levels.slice(path.value.length - 1).map((level) => level.folder.name).join(' › ')
</script>

<template>
  <section :aria-label="t.searchResults" :aria-busy="searching">
    <div class="summary">
      <p ref="summary" role="status" tabindex="-1">
        {{ summaryText }}
        <span v-for="note in notes" :key="note" class="skipped">{{ note }}</span>
      </p>
      <button v-if="searching" type="button" class="button" @click="stop">{{ t.stop }}</button>
    </div>
    <ul>
      <li v-for="(result, index) in results" :key="index">
        <button type="button" class="result" @click="openResult(result)">
          <EntryIcon :entry="result.entry" />
          <TypeLabel class="type" :entry="result.entry" />
          <span class="found">
            <FileName :name="result.entry.name" />
            <small v-if="result.line" class="line"><bdi>{{ result.line.before }}<mark>{{ result.line.word }}</mark>{{ result.line.after }}</bdi></small>
            <small><FileName :name="placeOf(result)" /></small>
          </span>
          <RiskIcon
            v-if="result.entry.kind === 'file' && nameRisk(result.entry.name)"
            :risk="nameRisk(result.entry.name)!"
          />
        </button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
section {
  flex: 1 0 12rem;
  overflow: auto;
}

@media (max-width: 48rem) {
  section {
    overflow: visible;
  }
}

.summary {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  min-height: 3rem;
  padding: 0.25rem 1rem 0.5rem;
  color: var(--muted);
}

.skipped {
  display: block;
}

li {
  border-block-end: 1px solid var(--line);
}

.result {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  width: 100%;
  min-height: 2.75rem;
  padding: 0.375rem 1rem;
  border: 0;
  background: none;
  text-align: start;
}

.result:hover {
  background: var(--hover);
}

.result:focus-visible {
  outline-offset: -2px;
}

.result > .type {
  margin-inline: -0.375rem;
}

.result > .found {
  min-width: 0;
  overflow-wrap: anywhere;
}

small {
  display: block;
  font-size: 0.8125rem;
  color: var(--muted);
}

.line {
  color: var(--text);
}

mark {
  background: var(--selected);
  color: inherit;
  font-weight: 600;
}
</style>
