import { computed, ref } from 'vue'
import { isArchive } from '@/lib/archives'
import type { Entry, FileEntry } from '@/lib/folders'
import { typeName } from '@/lib/names'
import { hasFilters, noFilters, passes } from '@/lib/searchFilters'
import { parseQuery } from '@/lib/searchQuery'
import { useFiles } from './useFiles'
import { useFolderSizes } from './useFolderSizes'

const COLUMNS = ['name', 'type', 'modified', 'size'] as const
export type Column = (typeof COLUMNS)[number]

const { entries, loadingDetails, opened } = useFiles()
const { sizesHere, counting } = useFolderSizes()

/** What the names in the list have to contain. */
const search = ref('')
/** They only count together with a search. */
const filters = ref(noFilters())
const ORDER_KEY = 'web-files-order'
const { column, descending } = readOrder()

function readOrder() {
  let [column, direction]: (string | undefined)[] = []
  try {
    ;[column, direction] = localStorage.getItem(ORDER_KEY)?.split(' ') ?? []
  } catch {
    // Private windows may block storage.
  }
  const known = COLUMNS.find((name) => name === column)
  // Newest first, because checking recent downloads is the main job.
  return { column: ref<Column>(known ?? 'modified'), descending: ref(known ? direction === 'descending' : true) }
}

/** Sorts by this column, or turns the order around. */
function sortBy(key: Column) {
  if (column.value === key) descending.value = !descending.value
  else {
    column.value = key
    descending.value = key === 'modified' || key === 'size'
  }
  try {
    localStorage.setItem(ORDER_KEY, `${key} ${descending.value ? 'descending' : 'ascending'}`)
  } catch {
    // The order then only stays until the page closes.
  }
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare

function sortValue(entry: Entry): number {
  // By name until everything is known, because otherwise files would keep changing places.
  if (column.value === 'name' || column.value === 'type' || loadingDetails.value) return 0
  if (entry.kind === 'file') return Number(entry[column.value] ?? 0)
  // Not while counting, because then folders would keep changing places.
  return column.value === 'size' && !counting.value ? (sizesHere.value.get(entry.name)?.size ?? 0) : 0
}

const typeOf = (entry: Entry) => (entry.kind === 'file' ? typeName(entry.name) : '')

function compare(a: Entry, b: Entry): number {
  if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1
  const order = column.value === 'type' ? byName(typeOf(a), typeOf(b)) : sortValue(a) - sortValue(b)
  if (order) return descending.value ? -order : order
  return column.value === 'name' && descending.value ? byName(b.name, a.name) : byName(a.name, b.name)
}

const matches = computed(() => {
  const query = parseQuery(search.value)
  const isFiltered = !!search.value.trim() && hasFilters(filters.value)
  const isShown = (entry: Entry) =>
    query.matches(entry.name) && (!isFiltered || (entry.kind === 'file' && passes(entry, filters.value)))
  return entries.value.filter(isShown).sort(compare)
})

/** The files before and after the open one. An archive would open as a folder, so it is left out. */
const neighbors = computed<{ previous: FileEntry | null; next: FileEntry | null }>(() => {
  const name = opened.value?.name
  const files = matches.value.filter((entry): entry is FileEntry => entry.kind === 'file' && (entry.name === name || !isArchive(entry)))
  const index = files.findIndex((entry) => entry.name === name)
  if (index < 0) return { previous: null, next: null }
  return { previous: files[index - 1] ?? null, next: files[index + 1] ?? null }
})

export const useListOrder = () => ({ search, filters, column, descending, sortBy, matches, neighbors })
