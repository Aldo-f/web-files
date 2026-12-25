import { extensionOf } from './names'

export type PreviewKind = 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'document' | 'sheet' | 'mail'

/** Other names for the same kind of picture. Browsers on Windows often save a JPG as .jfif. */
export const JPG_ENDINGS = ['jpg', 'jpeg', 'jfif', 'jpe', 'pjpeg', 'pjp']
export const isJpgName = (name: string) => JPG_ENDINGS.includes(extensionOf(name))

/**
 * The type comes from this list, never from the file itself. That way a downloaded
 * HTML file is always shown as text and can't run scripts inside this app.
 */
const TYPES: Record<string, [PreviewKind, string]> = {
  ...Object.fromEntries(JPG_ENDINGS.map((ending) => [ending, ['image', 'image/jpeg']])),
  png: ['image', 'image/png'],
  gif: ['image', 'image/gif'],
  webp: ['image', 'image/webp'],
  avif: ['image', 'image/avif'],
  bmp: ['image', 'image/bmp'],
  ico: ['image', 'image/x-icon'],
  svg: ['image', 'image/svg+xml'],
  // Shown as a JPG that is made of it. See heic.ts.
  heic: ['image', 'image/heic'],
  heif: ['image', 'image/heic'],
  mp4: ['video', 'video/mp4'],
  m4v: ['video', 'video/mp4'],
  webm: ['video', 'video/webm'],
  mov: ['video', 'video/mp4'],
  mkv: ['video', 'video/x-matroska'],
  mp3: ['audio', 'audio/mpeg'],
  m4a: ['audio', 'audio/mp4'],
  m4b: ['audio', 'audio/mp4'],
  aac: ['audio', 'audio/aac'],
  wav: ['audio', 'audio/wav'],
  ogg: ['audio', 'audio/ogg'],
  oga: ['audio', 'audio/ogg'],
  opus: ['audio', 'audio/ogg'],
  weba: ['audio', 'audio/webm'],
  mka: ['audio', 'audio/x-matroska'],
  flac: ['audio', 'audio/flac'],
  pdf: ['pdf', 'application/pdf'],
  docx: ['document', ''],
  pptx: ['document', ''],
  odt: ['document', ''],
  odp: ['document', ''],
  xlsx: ['sheet', ''],
  ods: ['sheet', ''],
  eml: ['mail', ''],
  msg: ['mail', ''],
}

const TEXT_EXTENSIONS = new Set(
  (
    'txt md csv tsv log json xml yml yaml ini cfg conf toml html htm css js mjs ts tsx jsx vue ' +
    'py java c h cpp cs go rs php rb sh bat cmd ps1 sql reg srt vtt tex gitignore env'
  ).split(' '),
)

/** Text files whose whole name tells what they are, without a leading dot. */
const TEXT_NAMES = new Set('gitignore env editorconfig npmrc readme license dockerfile makefile'.split(' '))

export const TEXT_LIMIT = 512 * 1024

export function previewType(name: string): { kind: PreviewKind; mime: string } | null {
  const extension = extensionOf(name)
  const known = Object.hasOwn(TYPES, extension) ? TYPES[extension] : undefined
  if (known) return { kind: known[0], mime: known[1] }
  const isTextName = !extension && TEXT_NAMES.has(name.replace(/^\./, '').toLowerCase())
  if (isTextName || TEXT_EXTENSIONS.has(extension)) return { kind: 'text', mime: 'text/plain' }
  return null
}

/** Text with rows and columns. */
export const isTable = (name: string) => ['csv', 'tsv'].includes(extensionOf(name))

export const SVG_LIMIT = 5 * 1024 * 1024

/** Types a browser can show as a page that runs scripts. */
const PAGE_TYPE = /[/+](html|xml|xsl)\b/i

export const canRunScripts = (mime: string) => PAGE_TYPE.test(mime)

const dataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })

/** A `blob:` address belongs to this site and a `data:` address doesn't, so scripts never get the first. */
export async function previewUrl(file: File): Promise<string> {
  return canRunScripts(file.type) ? dataUrl(file) : URL.createObjectURL(file)
}

export interface TextContent {
  text: string
  /** The name of the encoding, as for a `TextDecoder`. */
  encoding: string
  /** Why the text can be viewed but not edited, or null when it can be edited. */
  viewOnly: 'large' | 'encoding' | 'blocked' | null
  /** Turns edited text back into a file with the same line endings and byte order mark. */
  encode(text: string, name: string): File
}

/**
 * In UTF-16, half of the bytes of Western text are 0. Which half tells the order.
 * Returns null when the zeros mean something else.
 */
function wideEncoding(bytes: Uint8Array): string | null {
  const zeros = [0, 0]
  for (const [index, byte] of bytes.entries()) if (!byte) zeros[index % 2]!++
  const [first, second] = zeros as [number, number]
  const isMost = (count: number) => count > bytes.length / 4
  if (isMost(first) === isMost(second)) return null
  return isMost(second) ? 'utf-16le' : 'utf-16be'
}

function decode(bytes: Uint8Array, cut: boolean): { text: string; encoding: string; utf8: boolean } {
  const as = (encoding: string) => ({ text: new TextDecoder(encoding).decode(bytes), encoding, utf8: false })
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return as('utf-16le')
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return as('utf-16be')
  // Text never has zeros, so writing this back as text would break it for its own program.
  const hasZeros = bytes.includes(0)
  const wide = hasZeros && wideEncoding(bytes)
  if (wide) return as(wide)
  try {
    // When streaming, a character cut in half at the end is not an error.
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: cut })
    return { text, encoding: 'utf-8', utf8: !hasZeros }
  } catch {
    return as('windows-1252')
  }
}

function restoreLineEndings(original: string, edited: string): string {
  const lineBreak = /\r\n?|\n/g
  const normalized = edited.replace(lineBreak, '\n')
  const endings = original.match(lineBreak) ?? []
  if (!endings.length) return normalized

  const counts = new Map<string, number>()
  for (const ending of endings) counts.set(ending, (counts.get(ending) ?? 0) + 1)
  let preferred = '\n'
  let most = 0
  for (const [ending, count] of counts) {
    // Map iteration keeps the first original ending when counts tie.
    if (count > most) {
      preferred = ending
      most = count
    }
  }
  if (counts.size === 1) return normalized.replace(/\n/g, preferred)

  const originalLines = original.split(lineBreak)
  const lines = normalized.split('\n')
  const offset = originalLines.length - lines.length
  let prefix = 0
  let suffixStart = lines.length
  if (offset !== 0) {
    // When lines are inserted or removed, keep matching ends without a
    // quadratic diff on large text files.
    while (
      prefix < Math.min(originalLines.length, lines.length) &&
      originalLines[prefix] === lines[prefix]
    ) prefix++
    while (
      suffixStart > prefix && suffixStart + offset > prefix &&
      originalLines[suffixStart + offset - 1] === lines[suffixStart - 1]
    ) suffixStart--
  }

  let previousEnding = ''
  return lines.map((line, index) => {
    if (index === lines.length - 1) return line
    const unchanged = offset === 0
      ? line === originalLines[index]
      : index < prefix || index >= suffixStart
    const originalIndex = index >= suffixStart ? index + offset : index
    let ending = (unchanged ? endings[originalIndex] : undefined) ?? preferred
    // An empty line between CR and LF must not collapse into one CRLF.
    if (!line && previousEnding === '\r' && ending === '\n') ending = '\r\n'
    previousEnding = ending
    return line + ending
  }).join('')
}

export async function readText(file: File): Promise<TextContent> {
  const bytes = new Uint8Array(await file.slice(0, TEXT_LIMIT).arrayBuffer())
  const cut = file.size > TEXT_LIMIT
  const { text, encoding, utf8 } = decode(bytes, cut)
  const mark = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? '\ufeff' : ''

  let viewOnly: TextContent['viewOnly'] = null
  if (cut) viewOnly = 'large'
  else if (!utf8) viewOnly = 'encoding'

  return {
    text,
    encoding,
    viewOnly,
    encode: (edited, name) => new File([mark + restoreLineEndings(text, edited)], name),
  }
}
