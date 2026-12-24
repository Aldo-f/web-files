<script setup lang="ts">
import { onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useFiles } from '@/composables/useFiles'
import { t } from '@/i18n'
import { nameRisk } from '@/lib/risk'
import { searchBelow, type SearchResult } from '@/lib/search'
import EntryIcon from './EntryIcon.vue'
import FileName from './FileName'
import RiskIcon from './RiskIcon.vue'
import TypeLabel from './TypeLabel.vue'

const MAX_RESULTS = 300
/** Waits for a pause in typing, because searching reads folders and zips. */
const DELAY = 300

const props = defineProps<{ search: string; refreshes: number }>()
const { path, job, openResult } = useFiles()

const results = shallowRef<SearchResult[]>([])
const searching = ref(false)
/** Folders and zips that could not be read. */
const skipped = ref(0)

/** A finished job can have renamed, deleted or added something. */
const jobsDone = ref(0)
watch(job, (running) => {
  if (!running) jobsDone.value++
})

// Not for every new list of files: that also changes when a result is opened or the tab gets
// focus, and searching reads every folder and zip again.
watch(
  [() => props.search, () => props.refreshes, jobsDone] as const,
  async ([search], [searchBefore], onCleanup) => {
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const { signal } = controller
    searching.value = true
    if (search !== searchBefore) {
      await new Promise((resolve) => setTimeout(resolve, DELAY))
      if (signal.aborted) return
      results.value = []
    }
    skipped.value = 0
    // The same search keeps its old results on screen until there are new ones.
    let found: SearchResult[] = []
    for await (const result of searchBelow(path.value, search, signal, () => skipped.value++)) {
      if (signal.aborted) return
      found = [...found, result]
      results.value = found
      if (found.length >= MAX_RESULTS) break
    }
    if (signal.aborted) return
    results.value = found
    searching.value = false
  },
  { immediate: true },
)
onBeforeUnmount(() => (results.value = []))

/** The folders between here and the result. */
const placeOf = ({ levels }: SearchResult) =>
  levels.slice(path.value.length - 1).map((level) => level.folder.name).join(' › ')
</script>

<template>
  <section :aria-label="t.searchResults" :aria-busy="searching">
    <p class="summary" role="status">
      {{ searching ? t.searching : results.length >= MAX_RESULTS ? t.tooManyResults(MAX_RESULTS) : t.resultCount(results.length) }}
      <span v-if="!searching && skipped" class="skipped">{{ t.searchSkipped(skipped) }}</span>
    </p>
    <ul>
      <li v-for="(result, index) in results" :key="index">
        <button type="button" @click="openResult(result)">
          <EntryIcon :entry="result.entry" />
          <TypeLabel class="type" :entry="result.entry" />
          <span class="found">
            <FileName :name="result.entry.name" />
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
  padding: 0.25rem 1rem 0.5rem;
  color: var(--muted);
}

.skipped {
  display: block;
}

li {
  border-block-end: 1px solid var(--line);
}

button {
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

button:hover {
  background: var(--hover);
}

button:focus-visible {
  outline-offset: -2px;
}

button > .type {
  margin-inline: -0.375rem;
}

button > .found {
  min-width: 0;
  overflow-wrap: anywhere;
}

small {
  display: block;
  font-size: 0.8125rem;
  color: var(--muted);
}
</style>
