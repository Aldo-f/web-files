import { extensionOf } from './names'

export type PreviewKind = 'image' | 'video' | 'audio' | 'pdf' | 'text'

/**
 * The type comes from this list, never from the file itself. That way a downloaded
 * HTML file is always shown as text and can't run scripts inside this app.
 */
const TYPES: Record<string, [PreviewKind, string]> = {
  jpg: ['image', 'image/jpeg'],
  jpeg: ['image', 'image/jpeg'],
  png: ['image', 'image/png'],
  gif: ['image', 'image/gif'],
  webp: ['image', 'image/webp'],
  avif: ['image', 'image/avif'],
  bmp: ['image', 'image/bmp'],
  ico: ['image', 'image/x-icon'],
  svg: ['image', 'image/svg+xml'],
  mp4: ['video', 'video/mp4'],
  m4v: ['video', 'video/mp4'],
  webm: ['video', 'video/webm'],
  mov: ['video', 'video/mp4'],
  mp3: ['audio', 'audio/mpeg'],
  m4a: ['audio', 'audio/mp4'],
  wav: ['audio', 'audio/wav'],
  ogg: ['audio', 'audio/ogg'],
  flac: ['audio', 'audio/flac'],
  pdf: ['pdf', 'application/pdf'],
}

const TEXT_EXTENSIONS = new Set(
  (
    'txt md csv tsv log json xml yml yaml ini cfg conf toml html htm css js mjs ts tsx jsx vue ' +
    'py java c h cpp cs go rs php rb sh bat cmd ps1 sql reg srt vtt tex gitignore env'
  ).split(' '),
)

export const TEXT_LIMIT = 512 * 1024

export function previewType(name: string): { kind: PreviewKind; mime: string } | null {
  const extension = extensionOf(name)
  const known = Object.hasOwn(TYPES, extension) ? TYPES[extension] : undefined
  if (known) return { kind: known[0], mime: known[1] }
  if (TEXT_EXTENSIONS.has(extension)) return { kind: 'text', mime: 'text/plain' }
  return null
}

export interface TextContent {
  text: string
  /** Why the text can be viewed but not edited, or null when it can be edited. */
  viewOnly: string | null
  /** Turns edited text back into a file with the same line endings and byte order mark. */
  encode(text: string, name: string): File
}

function decode(bytes: Uint8Array, cut: boolean): { text: string; utf8: boolean } {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(bytes), utf8: false }
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(bytes), utf8: false }
  }
  try {
    // When streaming, a character cut in half at the end is not an error.
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: cut })
    return { text, utf8: true }
  } catch {
    return { text: new TextDecoder('windows-1252').decode(bytes), utf8: false }
  }
}

export async function readText(file: File): Promise<TextContent> {
  const bytes = new Uint8Array(await file.slice(0, TEXT_LIMIT).arrayBuffer())
  const cut = file.size > TEXT_LIMIT
  const { text, utf8 } = decode(bytes, cut)
  const mark = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? '\ufeff' : ''
  const windowsLines = text.includes('\r\n')

  let viewOnly: string | null = null
  if (cut) viewOnly = 'This file is large, so only the first 512 KB is shown.'
  else if (!utf8) viewOnly = 'This file isn\u2019t saved as UTF-8, so it can only be viewed.'

  return {
    text,
    viewOnly,
    encode: (edited, name) => {
      const lines = edited.replace(/\r\n?/g, '\n')
      return new File([mark + (windowsLines ? lines.replace(/\n/g, '\r\n') : lines)], name)
    },
  }
}
