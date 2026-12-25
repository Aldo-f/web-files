import { detectType } from './risk'

/** Enough for the start of a rar, which tells whether it is a part of a set. */
const HEAD_LENGTH = 64

/** `number` is unknown for the last part of a split zip, which has a normal name. */
export interface ArchivePart {
  number: number | null
}

/** `x.z01`, `x.r00`, `x.7z.001` and `x.part1.rar`. */
const PARTS = [/\.z(\d{2,3})$/i, /\.r(\d{2})$/i, /\.(?:7z|zip|rar|tar|gz|bz2|xz|tgz)\.(\d{3})$/i, /\.part(\d+)\.rar$/i]
const OLD_RAR = 1
const NAMED_RAR = 3
/** The first part of an old rar is `x.rar` itself, so `x.r00` is the second. */
const FIRST_OLD_RAR = 2

export function partInName(name: string): ArchivePart | null {
  for (const [index, pattern] of PARTS.entries()) {
    const digits = pattern.exec(name)?.[1]
    if (digits) return { number: Number(digits) + (index === OLD_RAR ? FIRST_OLD_RAR : 0) }
  }
  return null
}

const RAR4 = [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]
const RAR5 = [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00]
const MAIN_HEADER = { rar4: 0x73, rar5: 1 }
const HAS_EXTRA = 1
const IS_VOLUME = 1

const startsWith = (head: Uint8Array, bytes: number[]) => bytes.every((byte, index) => head[index] === byte)

/** Whether a rar says that it is one of a set, or null when it doesn't tell. */
function isRarVolume(head: Uint8Array): boolean | null {
  // After the mark: a checksum of 2 bytes, the kind of header, and its flags.
  if (startsWith(head, RAR4)) return head[9] === MAIN_HEADER.rar4 ? (head[10]! & IS_VOLUME) > 0 : null
  if (!startsWith(head, RAR5)) return null
  // Here a checksum of 4 bytes comes first, and then numbers that take 1 or more bytes each.
  let at = RAR5.length + 4
  const next = () => {
    let value = 0
    for (let shift = 0; at < head.length; shift += 7) {
      const byte = head[at++]!
      value += (byte & 0x7f) << shift
      if (byte < 0x80) break
    }
    return value
  }
  next()
  if (next() !== MAIN_HEADER.rar5) return null
  if (next() & HAS_EXTRA) next()
  return (next() & IS_VOLUME) > 0
}

export interface ArchiveStart {
  /** What the contents are, when that can be seen. */
  type: ReturnType<typeof detectType>
  /** Set when other files are needed as well. */
  part: ArchivePart | null
}

/** Looks at the start of an archive, because its name can be wrong. */
export async function readArchiveStart(file: File, name: string): Promise<ArchiveStart> {
  const head = new Uint8Array(await file.slice(0, HEAD_LENGTH).arrayBuffer())
  const named = partInName(name)
  const isVolume = isRarVolume(head)
  const isWholeRar = isVolume === false && PARTS[NAMED_RAR]!.test(name)
  return { type: detectType(head), part: isWholeRar ? null : (named ?? (isVolume ? { number: null } : null)) }
}
