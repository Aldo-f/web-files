import { Archive, Copy, Download, Files, FolderInput, ImageDown, PackagePlus, Pencil, ShieldCheck, Trash2, Undo2 } from '@lucide/vue'
import type { FunctionalComponent } from 'vue'
import { t } from '@/i18n'
import { isArchive } from '@/lib/archives'
import { canConvert } from '@/lib/convert'
import type { Entry, FileEntry } from '@/lib/folders'
import { fitsInPdf, isPdf } from '@/lib/pdf'
import { canRemoveDetails } from '@/lib/pictureDetails'
import { useFiles } from './useFiles'

/** `changes` is for what changes this folder. */
export interface EntryAction {
  id: 'open' | 'restore' | 'extract' | 'download' | 'zip' | 'pdf' | 'convert' | 'details' | 'copy' | 'move' | 'rename' | 'delete'
  icon: FunctionalComponent
  label: string
  short?: string
  key?: string
  isMain?: boolean
  changes?: boolean
  run: () => unknown
}

/** Actions that ask something first, in a dialog of the page. */
export interface EntryDialogs {
  extract(zip: FileEntry): void
  combine(items: FileEntry[], title: string): void
  convert(items: FileEntry[]): void
  copy(items: Entry[]): void
  move(items: Entry[]): void
  restore(items: Entry[]): void
  /** Asks for one name, or how to change several. */
  rename(items: Entry[]): void
}

const archiveIn = ([entry, ...others]: Entry[]) =>
  entry?.kind === 'file' && !others.length && isArchive(entry) ? entry : null

/** What can become one PDF: several PDFs and images, or a single image. */
function pdfSourcesIn(items: Entry[]) {
  const sources = items.filter((entry) => entry.kind === 'file' && fitsInPdf(entry.name)) as FileEntry[]
  const isUseful = sources.length > 1 || (sources.length === 1 && !isPdf(sources[0]!.name))
  return isUseful && sources.length === items.length ? sources : null
}

/** The items, when each of them is a picture that can be used. */
const picturesIn = (items: Entry[], isGood: (name: string) => boolean) =>
  !inTrash.value && items.every((entry) => entry.kind === 'file' && isGood(entry.name)) ? (items as FileEntry[]) : null

const { inTrash, downloadItems, createZip, copyWithoutDetails, remove } = useFiles()

/** What can be done with these items, for the bar below the list and the menu of a file. */
export function entryActions(items: Entry[], dialogs: EntryDialogs): EntryAction[] {
  if (!items.length) return []
  const zip = archiveIn(items)
  const sources = pdfSourcesIn(items)
  const convertible = picturesIn(items, canConvert)
  const pictures = picturesIn(items, canRemoveDetails)
  const pdfLabel = sources?.some(({ name }) => isPdf(name)) ? t.value.combinePdfs : t.value.createPdf
  const actions: (EntryAction | false)[] = [
    inTrash.value && { id: 'restore', icon: Undo2, label: t.value.restore, isMain: true, changes: true, run: () => dialogs.restore(items) },
    !!zip && { id: 'extract', icon: Archive, label: t.value.extract, run: () => dialogs.extract(zip) },
    { id: 'download', icon: Download, label: items.length > 1 ? t.value.downloadAsZip : t.value.download, short: t.value.download, run: () => downloadItems(items) },
    { id: 'zip', icon: PackagePlus, label: t.value.createZip, changes: true, run: () => createZip(items) },
    !!sources && { id: 'pdf', icon: Files, label: pdfLabel, changes: true, run: () => dialogs.combine(sources, pdfLabel) },
    { id: 'copy', icon: Copy, label: t.value.copyTo, run: () => dialogs.copy(items) },
    { id: 'move', icon: FolderInput, label: t.value.moveTo, changes: true, run: () => dialogs.move(items) },
    { id: 'rename', icon: Pencil, label: t.value.rename, key: 'F2', changes: true, run: () => dialogs.rename(items) },
    { id: 'delete', icon: Trash2, label: inTrash.value ? t.value.deleteForGood : t.value.delete, key: t.value.deleteKey, changes: true, run: () => remove(items) },
    // After the others, so these stay in the bar when there is little room.
    !!convertible && { id: 'convert', icon: ImageDown, label: t.value.convertPictures, changes: true, run: () => dialogs.convert(convertible) },
    !!pictures && { id: 'details', icon: ShieldCheck, label: t.value.copyWithoutDetails(items.length), changes: true, run: () => copyWithoutDetails(pictures) },
  ]
  return actions.filter((action) => action !== false)
}
