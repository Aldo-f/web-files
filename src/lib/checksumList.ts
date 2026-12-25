import { algorithmOf, type Algorithm } from './checksum'
import { splitName } from './names'

export interface ListedChecksum {
  /** With a slash between the names. */
  path: string
  algorithm: Algorithm
  /** As hexadecimal digits in lower case. */
  value: string
}

const LIST_ENDING = /\.(?:md5|sha1|sha256|sha384|sha512)$/i
const LIST_NAME = /^(?:md5|sha\d+)sums?(?:\.txt)?$/i
export const isChecksumList = (name: string) => LIST_ENDING.test(name) || LIST_NAME.test(name)

const SIZE_LIMIT = 50 * 1024 * 1024

/** "code  name" as sha256sum and 7-Zip write it. A star is for binary files, a backslash for special letters. */
const PLAIN = /^(\\?)([0-9a-f]{32,128})(?:[ \t]+\*?(.+))?$/i
/** "SHA256 (name) = code", as BSD and openssl write it. */
const IN_BRACKETS = /^(?:md5|sha[\d-]+) ?\((.+)\) ?= ?([0-9a-f]{32,128})$/i

const SPECIAL: Record<string, string> = { '\\\\': '\\', '\\n': '\n', '\\r': '\r' }

/** With a slash between the names, and without the "./" that some programs put first. */
const clean = (path: string) =>
  path
    .split('/')
    .filter((name) => name && name !== '.')
    .join('/')

/** Files of PowerShell are UTF-16, and older programs use the letters of Windows. */
function decode(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

/** Returns null when there is no list in the text. `listName` is for a list with only a code. */
export function parseChecksumList(text: string, listName: string): ListedChecksum[] | null {
  const found = new Map<string, ListedChecksum>()
  for (const line of text.split(/\r?\n/)) {
    const inBrackets = IN_BRACKETS.exec(line.trim())
    const [, escaped, code, name] = inBrackets ? [null, '', inBrackets[2], inBrackets[1]] : (PLAIN.exec(line.trimEnd()) ?? [])
    const algorithm = code && algorithmOf(code)
    if (!algorithm) continue
    const written = name ?? splitName(listName).base
    // Only with that sign at the start is a backslash not the one between folders of Windows.
    const path = clean(escaped ? written.replace(/\\[\\nr]/g, (sign) => SPECIAL[sign]!) : written.replaceAll('\\', '/'))
    const known = found.get(path)
    if (path && (!known || known.value.length < code.length)) found.set(path, { path, algorithm, value: code.toLowerCase() })
  }
  return found.size ? [...found.values()] : null
}

export async function readChecksumList(file: File): Promise<ListedChecksum[] | null> {
  if (file.size > SIZE_LIMIT) return null
  return parseChecksumList(decode(new Uint8Array(await file.arrayBuffer())), file.name)
}

/** As sha256sum writes it, so `sha256sum -c` and 7-Zip can check it. */
export function formatChecksumList(list: ListedChecksum[]): string {
  return list
    .map(({ path, value }) => {
      const written = path.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('\r', '\\r')
      return `${written === path ? '' : '\\'}${value} *${written}\n`
    })
    .join('')
}
