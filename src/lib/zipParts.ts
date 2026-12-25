import { BlobReader, BlobWriter, type Entry as ZipItem, ZipReader, ZipWriter } from '@zip.js/zip.js'
import { splitName } from './names'

/** What a file adds to a zip besides its contents and its name, which is in it twice. With room to spare. */
const ENTRY_ROOM = 256
/** The record at the end of a zip. */
const END_ROOM = 128

const encoder = new TextEncoder()
const roomFor = ({ filename, compressedSize }: ZipItem) =>
  compressedSize + 2 * encoder.encode(filename).length + ENTRY_ROOM

interface SplitZip {
  parts: Blob[]
  /** The paths of files that don't fit in a part. */
  tooLarge: string[]
}

/** Divides the files of a zip over ordinary zips, each no larger than the limit. Nothing is unpacked. */
export async function splitZip(zip: Blob, limit: number, signal?: AbortSignal): Promise<SplitZip> {
  const entries = await new ZipReader(new BlobReader(zip)).getEntries()
  const groups: ZipItem[][] = []
  const tooLarge: string[] = []
  let left = 0
  for (const entry of entries) {
    const room = roomFor(entry)
    if (room > limit - END_ROOM) {
      tooLarge.push(entry.filename)
      continue
    }
    if (!groups.length || room > left) {
      groups.push([])
      left = limit - END_ROOM
    }
    groups.at(-1)!.push(entry)
    left -= room
  }
  // Folders alone are no reason for a zip next to the pieces of a large file.
  const filled = groups.filter((group) => !tooLarge.length || group.some(({ directory }) => !directory))
  const parts: Blob[] = []
  for (const group of filled) parts.push(await copyItems(group, signal))
  return { parts, tooLarge }
}

async function copyItems(entries: ZipItem[], signal?: AbortSignal): Promise<Blob> {
  const writer = new ZipWriter(new BlobWriter('application/zip'), { signal })
  for (const entry of entries) {
    signal?.throwIfAborted()
    if (entry.directory) await writer.add(entry.filename, undefined, { directory: true, entry })
    else {
      const data = await entry.getData(new BlobWriter(), { passThrough: true, signal })
      await writer.add(entry.filename, new BlobReader(data), { entry, passThrough: true })
    }
  }
  return writer.close()
}

/** 7-Zip gives the pieces of a file these names too. */
export const pieceName = (name: string, number: number) => `${name}.${String(number).padStart(3, '0')}`

export function pieceInName(name: string): { base: string; number: number } | null {
  const [, base, digits] = /^(.+)\.(\d{3}|[1-9]\d{3,4})$/.exec(name) ?? []
  return base && Number(digits) > 0 ? { base, number: Number(digits) } : null
}

export function cutInPieces(file: Blob, size: number): Blob[] {
  const count = Math.ceil(file.size / size)
  return Array.from({ length: count }, (_, index) => file.slice(index * size, (index + 1) * size))
}

/** A name of which none of the pieces is taken. */
export function freeForPieces(name: string, count: number, isTaken: (name: string) => boolean): string {
  const { base, extension } = splitName(name)
  for (let number = 1; ; number++) {
    const free = number === 1 ? name : `${base} (${number})${extension}`
    if (!Array.from({ length: count }, (_, index) => pieceName(free, index + 1)).some(isTaken)) return free
  }
}

/** The pieces of a file between these names, in order, and the ones that have to be there as well. */
export function findPieces(names: string[], base: string) {
  const found = new Map(
    names.flatMap((name) => {
      const piece = pieceInName(name)
      return piece?.base === base ? [[piece.number, name] as const] : []
    }),
  )
  const last = Math.max(0, ...found.keys())
  const numbers = Array.from({ length: last }, (_, index) => index + 1)
  return {
    pieces: numbers.flatMap((number) => found.get(number) ?? []),
    missing: numbers.filter((number) => !found.has(number)).map((number) => pieceName(base, number)),
  }
}
