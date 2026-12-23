import { canRunScripts } from './preview'

/** Larger files go through the browser's own downloads, because a save dialog needs them in memory. */
const MAX_IN_MEMORY = 500 * 1024 * 1024

/** Where to save a file. Null when there is no save dialog, or the browser doesn't allow it. */
export type Place = FileSystemFileHandle | 'cancelled' | null

export const canChoosePlace = (file: File) => !!window.showSaveFilePicker && file.size <= MAX_IN_MEMORY

/**
 * The browser empties an existing file as soon as it is picked, and that can be the very file
 * that this one still reads from. So call this only with the contents in memory.
 */
export async function choosePlace(name: string): Promise<Place> {
  try {
    return await window.showSaveFilePicker!({ id: 'web-files-save', startIn: 'downloads', suggestedName: name })
  } catch (error) {
    return error instanceof DOMException && error.name === 'AbortError' ? 'cancelled' : null
  }
}

/** Returns false when the browser doesn't allow writing there. */
export async function writeTo(place: FileSystemFileHandle, file: File, signal?: AbortSignal): Promise<boolean> {
  let writable: FileSystemWritableFileStream
  try {
    writable = await place.createWritable()
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotAllowedError') return false
    throw error
  }
  // Closes it too. Only then the file is really there.
  await file.stream().pipeTo(writable, { signal })
  return true
}

/** Browsers leave out the dots at the start of a downloaded name. */
export const downloadedName = (name: string) => name.replace(/^\.+/, '')

export function download(file: File) {
  // Without its type, the browser never treats the address as a page of this site.
  const content = canRunScripts(file.type) ? file.slice(0, file.size, 'application/octet-stream') : file
  const url = URL.createObjectURL(content)
  const link = document.createElement('a')
  link.href = url
  link.download = file.name
  link.click()
  // The browser needs the address until it has started the download.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
