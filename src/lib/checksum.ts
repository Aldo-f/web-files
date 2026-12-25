import type { FileEntry } from './folders'
import { fitsInMemory } from './hold'

/** From strong to weak. */
const ALGORITHMS = ['SHA-512', 'SHA-384', 'SHA-256', 'SHA-1', 'MD5'] as const
export type Algorithm = (typeof ALGORITHMS)[number]

const BY_LENGTH: Record<number, Algorithm> = {
  32: 'MD5',
  40: 'SHA-1',
  64: 'SHA-256',
  96: 'SHA-384',
  128: 'SHA-512',
}

/** Null when this many digits is no known checksum. */
export const algorithmOf = (digits: string): Algorithm | null => BY_LENGTH[digits.length] ?? null

const BYTES = [64, 48, 32, 20, 16]
const HEX = BYTES.map((count) => `[0-9a-f]{${count * 2}}`).join('|')
/** Pairs with one colon or space between them, as openssl and older versions of certutil print. */
const PAIRS = BYTES.map((count) => `[0-9a-f]{2}(?:[: ][0-9a-f]{2}){${count - 1}}`).join('|')
/** A code that goes on, as in "build-<code>.txt", is part of a name. */
const CHECKSUM = new RegExp(
  [
    String.raw`\bsha(?:256|384|512)-[a-z0-9+/]{43,86}={0,2}(?![a-z0-9+/=])`,
    String.raw`(?<![0-9a-z])(?:${HEX})(?![0-9a-z]|[-_.][0-9a-z])`,
    String.raw`(?<![0-9a-z])(?<!(?<![0-9a-z])[0-9a-f]{2}[: ])(?:${PAIRS})(?![0-9a-z]|[: ][0-9a-f]{2}(?![0-9a-z]))`,
  ].join('|'),
  'gi',
)

const LABEL = String.raw`(?:sha-?\d+|md5)(?:sum)?`
const ONLY_LABEL = new RegExp(String.raw`^[\s\\|*\`]*(?:${LABEL})?[\s:=_|*\`-]*$`, 'i')
const LABEL_AT_START = new RegExp(String.raw`^${LABEL}[\s:]+`, 'i')
const LABEL_AT_END = new RegExp(String.raw`[\s:]+${LABEL}$`, 'i')
/** "SHA256 (file.zip) = ", as BSD and openssl print. */
const IN_BRACKETS = /^\s*[\w/-]+ ?\((.+)\)\s*=\s*$/

/** The number a browser adds when the name already exists, as in "file (1).zip". */
const COPY_NUMBER = / ?\(\d+\)(?=(?:\.[^.]+){0,2}$)/

interface Line {
  algorithm: Algorithm
  value: string
  names: string[]
}

/** The checksums in pasted text that can belong to a file. */
export interface PastedChecksums {
  algorithm: Algorithm
  values: string[]
  /** False for a list that doesn't say which checksum is for this file. */
  isForThisFile: boolean
}

function toHex(found: string): string | null {
  const [, encoded] = /^sha\d+-([a-z0-9+/]+=*)$/i.exec(found) ?? []
  const isHex = !encoded || (/^[0-9a-f]+$/i.test(encoded) && BY_LENGTH[encoded.length])
  if (isHex) return (encoded ?? found).replace(/[: ]/g, '').toLowerCase()
  try {
    return Array.from(atob(encoded), (char) => char.charCodeAt(0).toString(16).padStart(2, '0')).join('')
  } catch {
    return null
  }
}

/** The names in the rest of a line. A table can have more columns. */
function namesIn(rest: string): string[] {
  const inBrackets = IN_BRACKETS.exec(rest)?.[1]
  return (inBrackets ?? rest).split(/[|\t]/).map((cell) => {
    const name = cell
      .replace(/^[\s*`:=,]+|[\s*`:=,]+$/g, '')
      .replace(LABEL_AT_START, '')
      .replace(LABEL_AT_END, '')
    return (name.split(/[\\/]/).pop() ?? '').normalize()
  })
}

function readLine(line: string): Line[] {
  const found = [...line.matchAll(CHECKSUM)]
  const [first] = found
  const last = found.at(-1)
  if (!first || !last) return []

  const afterFirst = line.slice(first.index + first[0].length)
  const isAtStart = ONLY_LABEL.test(line.slice(0, first.index))
  const isAtEnd = /^[\s|`*]*$/.test(line.slice(last.index + last[0].length))
  const parts = isAtStart
    ? [{ text: first[0], rest: afterFirst }]
    : isAtEnd
      ? [{ text: last[0], rest: line.slice(0, last.index) }]
      : found.map(([text]) => ({ text, rest: '' }))
  return parts.flatMap(({ text, rest }) => {
    const value = toHex(text)
    const algorithm = value && BY_LENGTH[value.length]
    return value && algorithm ? [{ algorithm, value, names: namesIn(rest) }] : []
  })
}

/** Finds the checksum of a file in pasted text: one checksum, or a list with file names. */
export function parseChecksums(text: string, fileName: string): PastedChecksums | null {
  const lines = text.split(/\r?\n/).flatMap(readLine)
  const linesFor = (name: string) => lines.filter(({ names }) => names.includes(name))
  const name = fileName.normalize()
  let own = linesFor(name)
  if (!own.length) own = linesFor(name.replace(COPY_NUMBER, ''))

  const candidates = own.length ? own : lines
  const algorithm = ALGORITHMS.find((each) => candidates.some((line) => line.algorithm === each))
  if (!algorithm) return null
  const isForThisFile = own.length > 0 || new Set(lines.map(({ value }) => value)).size === 1
  const values = candidates.filter((line) => line.algorithm === algorithm).map(({ value }) => value)
  return { algorithm, values, isForThisFile }
}

const PART = 1024 * 1024
/** In milliseconds. After this much work the page gets a turn. */
const TURN = 50

/**
 * Lets the page handle clicks and draw. A timer can wait a second when the tab is in the
 * background, and `scheduler.yield()` goes on before the other work of the page.
 */
const pause = () =>
  new Promise<void>((resolve) => {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = () => {
      port1.close()
      resolve()
    }
    port2.postMessage(null)
  })

/** A policy of an organization can turn off WebAssembly, and then only a part of the files can be checked. */
export class ChecksumError extends Error {
  constructor(readonly reason: 'algorithm' | 'large') {
    super(reason)
  }
}

/** The browser can do this by itself too, but not for MD5, and only with the whole file in memory. */
async function browserChecksum(entry: FileEntry, algorithm: Algorithm, signal?: AbortSignal): Promise<string> {
  if (algorithm === 'MD5') throw new ChecksumError('algorithm')
  // Known before unpacking, for a file in a zip.
  if (entry.size !== null && !fitsInMemory(entry.size)) throw new ChecksumError('large')
  const file = await entry.read(signal)
  if (!fitsInMemory(file.size)) throw new ChecksumError('large')
  const digest = new Uint8Array(await crypto.subtle.digest(algorithm, await file.arrayBuffer()))
  signal?.throwIfAborted()
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Reads the file in parts, so its size doesn't matter. `onProgress` gets a number from 0 to 1. */
export async function checksum(
  entry: FileEntry,
  algorithm: Algorithm,
  { signal, onProgress }: { signal?: AbortSignal; onProgress?: (part: number) => void } = {},
): Promise<string> {
  if (typeof WebAssembly === 'undefined') return browserChecksum(entry, algorithm, signal)
  const { createMD5, createSHA1, createSHA256, createSHA384, createSHA512 } = await import('hash-wasm')
  const create = {
    MD5: createMD5,
    'SHA-1': createSHA1,
    'SHA-256': createSHA256,
    'SHA-384': createSHA384,
    'SHA-512': createSHA512,
  }
  const hash = await create[algorithm]()
  hash.init()
  let done = 0
  let turnStart = performance.now()
  const sink = new WritableStream<Uint8Array<ArrayBuffer>>({
    async write(chunk) {
      // A file in memory can come as one big chunk.
      for (let start = 0; start < chunk.length; start += PART) {
        const part = chunk.subarray(start, start + PART)
        hash.update(part)
        done += part.length
        if (performance.now() - turnStart < TURN) continue
        onProgress?.(entry.size ? Math.min(done / entry.size, 1) : 0)
        await pause()
        signal?.throwIfAborted()
        turnStart = performance.now()
      }
    },
  })
  await entry.writeTo(sink, signal)
  return hash.digest()
}
