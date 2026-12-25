import { isArchive } from './archives'
import type { FileEntry } from './folders'
import { extensionOf } from './names'
import { previewType } from './preview'
import { nameRisk } from './risk'

export const KINDS = ['documents', 'pictures', 'pdf', 'archives', 'suspicious'] as const
export const PERIODS = ['today', 'week', 'year'] as const
export const SIZES = [1, 10, 100, 1024].map((megabytes) => megabytes * 1024 * 1024)

export interface Filters {
  kind: (typeof KINDS)[number] | ''
  changed: (typeof PERIODS)[number] | ''
  /** In bytes, or 0 for every size. */
  larger: number
}

export const noFilters = (): Filters => ({ kind: '', changed: '', larger: 0 })
export const hasFilters = ({ kind, changed, larger }: Filters) => !!(kind || changed || larger)

const DOCUMENTS = new Set(
  ('pdf doc docx docm dot dotx odt rtf txt md tex epub xls xlsx xlsm xlsb ods csv tsv ppt pptx pptm pps ppsx odp ' +
  'pages numbers key').split(' '),
)
const MORE_PICTURES = new Set(['tif', 'tiff'])

const isKind: Record<(typeof KINDS)[number], (entry: FileEntry) => boolean> = {
  documents: ({ name }) => DOCUMENTS.has(extensionOf(name)),
  pictures: ({ name }) => previewType(name)?.kind === 'image' || MORE_PICTURES.has(extensionOf(name)),
  pdf: ({ name }) => extensionOf(name) === 'pdf',
  archives: isArchive,
  suspicious: ({ name }) => !!nameRisk(name),
}

/** The first moment of the period. A week is today and the six days before it. */
function startOf(period: (typeof PERIODS)[number], now: Date): Date {
  if (period === 'year') return new Date(now.getFullYear(), 0, 1)
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - (period === 'week' ? 6 : 0))
}

export const needsDetails = ({ changed, larger }: Filters) => !!(changed || larger)

/** A file without a known size or date doesn't pass a filter about it. */
export function passes(entry: FileEntry, { kind, changed, larger }: Filters, now = new Date()): boolean {
  if (kind && !isKind[kind](entry)) return false
  if (larger && !((entry.size ?? 0) > larger)) return false
  return !changed || (!!entry.modified && entry.modified >= startOf(changed, now))
}
