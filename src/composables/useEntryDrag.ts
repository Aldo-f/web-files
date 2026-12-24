import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { t } from '@/i18n'
import type { Entry, Folder } from '@/lib/folders'
import { showName } from '@/lib/showName'
import type { ZipArchive } from '@/lib/zip'
import { useFiles, type Level, type Location } from './useFiles'

const { current, here, archive, selected, selection, transfer } = useFiles()

/** How long to wait above a folder before it opens, so files can go deeper. */
const OPENS_AFTER = 800

interface Drag {
  /** Only for this drag, so files from another tab of this app are not taken for these. */
  type: string
  items: Entry[]
  folder: Folder
  archive: ZipArchive | null
  location: Location | null
}

/** A place to drop files. */
export interface DropPlace {
  /** What tells this place from the others on screen. */
  key: string
  location: Location | null
  /** The archive or location that the folder belongs to. */
  level: Level
  /** Null when it still has to be opened. */
  folder: Folder | null
  /** The folder in the list, which can be one of the files that are dragged. */
  entry?: Entry
  find: () => Promise<Folder>
  /** Goes into the folder when the files stay above it. */
  enter?: () => unknown
}

const drag = shallowRef<Drag | null>(null)
const over = ref<string | null>(null)
let opening: ReturnType<typeof setTimeout> | undefined

function leave() {
  clearTimeout(opening)
  over.value = null
}

const isMac = /Mac/.test(navigator.platform)
const wantsCopy = (event: DragEvent) => (isMac ? event.altKey : event.ctrlKey)

/** Moves within one location or archive, and otherwise copies. Null when nothing can go there. */
function effectAt(event: DragEvent, { items, folder, ...from }: Drag, place: DropPlace): 'copy' | 'move' | null {
  if (place.entry && items.some(({ kind, name }) => kind === 'directory' && name === place.entry!.name) && here.value === folder) return null
  const isWithin = from.location === place.location && from.archive === (place.level.archive ?? null)
  if (wantsCopy(event) || !isWithin) return 'copy'
  return place.folder === folder ? null : 'move'
}

const isOurs = (event: DragEvent) => !!drag.value && !!event.dataTransfer?.types.includes(drag.value.type)

/** The picture under the pointer. It has to be on the page while the browser copies it. */
function showLabel(event: DragEvent, items: Entry[]) {
  const label = document.createElement('div')
  label.className = 'drag-label'
  label.textContent = items.length === 1 ? showName(items[0]!.name) : t.value.items(items.length)
  document.body.append(label)
  event.dataTransfer!.setDragImage(label, -12, -12)
  setTimeout(() => label.remove())
}

/** Dragging files of the list to a folder. Only with a mouse: a finger scrolls or opens the menu. */
export function useEntryDrag() {
  const isMouse = ref(true)
  /** Takes the whole selection, when the dragged file is one of it. */
  function start(event: DragEvent, entry: Entry) {
    // Selected text can be dragged too.
    if (event.target !== event.currentTarget || !here.value) return
    const items = selected.value.has(entry.name) ? selection.value : [entry]
    const type = `application/x-web-files-${Math.random().toString(36).slice(2)}`
    drag.value = { type, items, folder: here.value, archive: archive.value, location: current.value }
    event.dataTransfer!.setData(type, type)
    event.dataTransfer!.effectAllowed = 'copyMove'
    showLabel(event, items)
  }

  function end() {
    leave()
    drag.value = null
  }

  return {
    canDrag: computed(() => isMouse.value),
    notePointer: ({ pointerType }: PointerEvent) => (isMouse.value = pointerType === 'mouse'),
    start,
    end,
  }
}

/** The events of what files can be dropped on. */
export function useDropPlaces() {
  onBeforeUnmount(leave)

  function hover(event: DragEvent, place: DropPlace) {
    if (!isOurs(event)) return
    const effect = effectAt(event, drag.value!, place)
    if (!effect) return leave()
    event.preventDefault()
    event.dataTransfer!.dropEffect = effect
    if (over.value === place.key) return
    leave()
    over.value = place.key
    if (place.enter) opening = setTimeout(place.enter, OPENS_AFTER)
  }

  async function drop(event: DragEvent, place: DropPlace) {
    if (!isOurs(event)) return
    event.preventDefault()
    const { items, folder, archive: zip } = drag.value!
    const effect = effectAt(event, drag.value!, place)
    leave()
    drag.value = null
    if (effect) await transfer(effect, items, place.folder ?? (await place.find()), place.level, { folder, archive: zip })
  }

  const dropOn = (place: () => DropPlace) => ({
    dragover: (event: DragEvent) => hover(event, place()),
    dragleave: (event: DragEvent) => {
      if (!(event.currentTarget as Node).contains(event.relatedTarget as Node | null)) leave()
    },
    drop: (event: DragEvent) => drop(event, place()),
  })

  return { over, dropOn }
}
