import { onBeforeUnmount, onMounted, watch } from 'vue'
import { useDialogs } from './useDialogs'
import { type Location, useFiles } from './useFiles'

/** Where someone was. By name, because a zip can be saved, changed or closed in the meantime. */
interface Place {
  location: Location | null
  folders: string[]
  file: string | null
}

/** The browser gives no sign when a step is not possible. */
const LONGEST_STEP = 1000

const { current, path, entries, opened, job, editorChanged, goTo, goToStart, goUp, open, closeFile } = useFiles()
const { question } = useDialogs()

const foldersNow = () => path.value.slice(1).map(({ folder }) => folder.name)
const placeNow = (): Place => ({
  location: current.value,
  folders: foldersNow(),
  file: opened.value?.name ?? null,
})

const countShared = (a: string[], b: string[]) => {
  const different = a.findIndex((name, index) => name !== b[index])
  return different < 0 ? a.length : different
}
const isSameFolder = (a: Place, b: Place) =>
  a.location === b.location && a.folders.length === b.folders.length && countShared(a.folders, b.folders) === a.folders.length
const isSame = (a: Place, b: Place) => isSameFolder(a, b) && a.file === b.file

/** Closes what is open and not on the way to `place`. */
async function leaveFor({ location, folders, file }: Place) {
  if (location !== current.value) await (location ? goTo(location) : goToStart())
  if (location !== current.value) return
  const now = foldersNow()
  const shared = countShared(now, folders)
  if (shared < now.length) await goUp(shared)
  else if (shared === folders.length && !file) await closeFile()
}

async function openByName(name: string) {
  const entry = entries.value.find((item) => item.name === name)
  if (entry) await open(entry)
}

/** Goes as far as possible, because something can be gone. Returns false when someone wants to stay. */
async function goToPlace(place: Place): Promise<boolean> {
  const before = placeNow()
  let isAsked = false
  const stop = watch(question, (asked) => {
    if (asked) isAsked = true
  }, { flush: 'sync' })
  await leaveFor(place)
  stop()
  if (isAsked && isSame(before, placeNow())) return false
  if (current.value !== place.location) return true

  for (const name of place.folders.slice(foldersNow().length)) {
    const depth = path.value.length
    await openByName(name)
    if (path.value.length === depth) return !editorChanged.value
  }
  if (place.file) await openByName(place.file)
  return !editorChanged.value
}

/**
 * Lets the Back button of the browser close the open file and go to the previous folder. The
 * history only gets a number, so no names end up in it.
 */
export function useBackButton() {
  const places: Place[] = []
  /** The number of the place that is on screen. */
  let at = 0
  let isMoving = false

  // Without a number it is an entry of something else, such as the preview of a PDF.
  const numberNow = (): number => history.state?.place ?? at

  function step(count: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        window.removeEventListener('popstate', done)
        resolve()
      }
      const timer = setTimeout(done, LONGEST_STEP)
      window.addEventListener('popstate', done)
      history.go(count)
    })
  }

  /** The browser went to another number, so go there too. */
  async function follow() {
    const to = numberNow()
    const place = places[to]
    if (!place && to < at) {
      // From before the page was loaded again. Nothing of that is left, so leave the site.
      places[to] = placeNow()
      at = to
      return step(-to - 1)
    }
    const before = placeNow()
    const isBusy = !!job.value || !!document.querySelector('dialog[open]')
    if (!place || isBusy || !(await goToPlace(place))) return step(at - numberNow())
    const isBack = to < at
    places[to] = placeNow()
    at = to
    // One press should do something, also when that folder is gone or already on screen.
    if (isBack && isSame(before, placeNow()) && places[to - 1]) await step(-1)
  }

  /** The page went to another place, so give that a number. */
  async function record() {
    const now = placeNow()
    const last = places[at]!
    const isClosed = isSameFolder(now, last) && last.file !== null && now.file === null
    if (isClosed && places[at - 1] && isSameFolder(now, places[at - 1]!)) {
      at--
      return step(-1)
    }
    // Back closes a file, and doesn't open the one before it.
    if (last.file !== null) {
      places[at] = now
      return
    }
    at++
    places.length = at
    places[at] = now
    history.pushState({ place: at }, '')
  }

  async function settle() {
    if (isMoving) return
    isMoving = true
    try {
      for (;;) {
        if (numberNow() !== at) await follow()
        else if (!isSame(placeNow(), places[at]!)) await record()
        else return
      }
    } finally {
      isMoving = false
    }
  }

  watch([path, opened], settle)
  onMounted(() => {
    at = numberNow()
    places[at] = placeNow()
    history.replaceState({ place: at }, '')
    window.addEventListener('popstate', settle)
  })
  onBeforeUnmount(() => window.removeEventListener('popstate', settle))
}
