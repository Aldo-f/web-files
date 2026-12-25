import { computed, ref } from 'vue'
import { isArchive } from '@/lib/archives'
import type { Entry, FileEntry } from '@/lib/folders'
import { searchable } from '@/lib/names'
import { useFiles } from './useFiles'
import { useFolderSizes } from './useFolderSizes'

export type Column = 'name' | 'modified' | 'size'

const { entries, loadingDetails, opened } = useFiles()
const { sizesHere, counting } = useFolderSizes()

/** What the names in the list have to contain. */
const search = ref('')
// Newest first, because checking recent downloads is the main job.
const column = ref<Column>('modified')
const descending = ref(true)

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare

function sortValue(entry: Entry): number {
  // By name until everything is known, because otherwise files would keep changing places.
  if (column.value === 'name' || loadingDetails.value) return 0
  if (entry.kind === 'file') return Number(entry[column.value] ?? 0)
  // Not while counting, because then folders would keep changing places.
  return column.value === 'size' && !counting.value ? (sizesHere.value.get(entry.name)?.size ?? 0) : 0
}

function compare(a: Entry, b: Entry): number {
  if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1
  const order = sortValue(a) - sortValue(b)
  if (order) return descending.value ? -order : order
  return column.value === 'name' && descending.value ? byName(b.name, a.name) : byName(a.name, b.name)
}

const matches = computed(() => {
  const text = searchable(search.value.trim())
  return entries.value.filter((entry) => searchable(entry.name).includes(text)).sort(compare)
})

/** The files before and after the open one. An archive would open as a folder, so it is left out. */
const neighbors = computed<{ previous: FileEntry | null; next: FileEntry | null }>(() => {
  const name = opened.value?.name
  const files = matches.value.filter((entry): entry is FileEntry => entry.kind === 'file' && (entry.name === name || !isArchive(entry)))
  const index = files.findIndex((entry) => entry.name === name)
  if (index < 0) return { previous: null, next: null }
  return { previous: files[index - 1] ?? null, next: files[index + 1] ?? null }
})

export const useListOrder = () => ({ search, column, descending, matches, neighbors })
