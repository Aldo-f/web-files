import type { MemoryFolder } from './folders'
import { findFile, OfficeTooLargeError } from './office'

/** In characters. A small file can repeat a text or picture many times. */
const TEXT_LIMIT = 5_000_000
const PICTURE_LIMIT = 100 * 1024 * 1024
/** Every element takes some room, also when it has no text. */
const ELEMENT_SIZE = 20

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
export const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (character) => ESCAPES[character]!)

const PICTURES: [string, RegExp][] = [
  ['image/png', /^\x89PNG/],
  ['image/jpeg', /^\xff\xd8\xff/],
  ['image/gif', /^GIF8/],
  ['image/webp', /^RIFF[^]{4}WEBP/],
  ['image/bmp', /^BM/],
]

/** The type comes from the contents, not from the name. */
export function pictureType(bytes: Uint8Array): string | undefined {
  const head = String.fromCharCode(...bytes.subarray(0, 12))
  return PICTURES.find(([, pattern]) => pattern.test(head))?.[0]
}

export function toBase64(bytes: Uint8Array): string {
  const parts: string[] = []
  // A multiple of 3, so the parts can be joined.
  for (let from = 0; from < bytes.length; from += 24_576) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(from, from + 24_576))))
  }
  return parts.join('')
}

/** The first element with this name, whatever prefix the file uses. */
export const childOf = (parent: Element | undefined, ...path: string[]): Element | undefined =>
  path.reduce<Element | undefined>(
    (element, name) => Array.from(element?.children ?? []).find(({ localName }) => localName === name),
    parent,
  )

export const valueOf = (element: Element | undefined, name: string): string | undefined =>
  Array.from(element?.attributes ?? []).find(({ localName }) => localName === name)?.value

/** A number of at least 1, such as how often a cell is repeated. */
export function countOf(element: Element, name: string, most = Infinity): number {
  const count = Math.trunc(Number(valueOf(element, name) ?? 1))
  return Math.min(Math.max(count || 1, 1), most)
}

/** Makes the HTML of a document. It still has to be cleaned before it is shown. */
export class PreviewHtml {
  /** Something is not in the preview. */
  isIncomplete = false
  private textLeft = TEXT_LIMIT
  private pictureLeft = PICTURE_LIMIT
  private readonly addresses = new Map<string, string>()

  constructor(private readonly root: MemoryFolder) {}

  text(value: string): string {
    this.spend(value.length)
    return escapeHtml(value)
  }

  element(name: string, contents: string, attributes: Record<string, string | number | undefined> = {}): string {
    this.spend(ELEMENT_SIZE)
    const all = Object.entries(attributes).flatMap(([key, value]) =>
      value === undefined ? [] : [` ${key}="${escapeHtml(String(value))}"`],
    )
    return `<${name}${all.join('')}>${contents}</${name}>`
  }

  /** Null when the browser can't show it, such as a drawing of Windows (.emf). */
  async picture(path: string, description = ''): Promise<string | null> {
    // Parts of the path can point up, and an address of a site is never followed.
    if (!path || /^[a-z][a-z\d+.-]*:|^\/\//i.test(path)) return null
    const address = this.addresses.get(path) ?? (await this.readPicture(path))
    this.addresses.set(path, address)
    this.pictureLeft -= address.length
    if (this.pictureLeft < 0) throw new OfficeTooLargeError()
    return address ? `<img src="${address}" alt="${this.text(description)}">` : null
  }

  private async readPicture(path: string): Promise<string> {
    const found = await findFile(this.root, path)
    if (!found) return ''
    const bytes = new Uint8Array(await (await found.file.read()).arrayBuffer())
    const mime = pictureType(bytes)
    return mime ? `data:${mime};base64,${toBase64(bytes)}` : ''
  }

  /** Refuses what would make the page too large. */
  spend(size: number) {
    this.textLeft -= size
    if (this.textLeft < 0) throw new OfficeTooLargeError()
  }
}
