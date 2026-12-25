import { type Mail, MailError, type MailFile, mailFile } from './mail'
import { toBase64 } from './previewHtml'

const SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
const LAST_SECTOR = 0xfffffffa
const NONE = 0xffffffff
const STORAGE = 1
const ROOT = 5
/** A message in a message is written again for each level, so not without end. */
const MAX_DEPTH = 5

/** A folder or file in the file. Outlook keeps a message in the format of old Office files. */
interface Item {
  name: string
  kind: number
  start: number
  size: number
  children: Map<string, Item>
}

/** Reads the older container format of Office: a small disk with sectors, files and folders. */
class CompoundFile {
  readonly root: Item
  private readonly view: DataView
  private readonly sectorSize: number
  private readonly smallSize: number
  private readonly smallLimit: number
  private readonly next: Uint32Array
  private readonly smallNext: Uint32Array
  private readonly small: Uint8Array
  /** Two names can point to the same contents, so a small file could become very large. */
  private room: number

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (bytes.length < 512 || SIGNATURE.some((byte, index) => bytes[index] !== byte)) throw new MailError()
    const [shift, smallShift] = [this.view.getUint16(30, true), this.view.getUint16(32, true)]
    if ((shift !== 9 && shift !== 12) || smallShift !== 6) throw new MailError()
    this.sectorSize = 1 << shift
    this.smallSize = 1 << smallShift
    this.smallLimit = this.view.getUint32(56, true)
    this.room = bytes.length * 4
    this.next = this.numbers(this.tableSectors())
    this.smallNext = this.numbers(this.chain(this.view.getUint32(60, true), this.next))
    this.root = this.readFolders(this.join(this.chain(this.view.getUint32(48, true), this.next)))
    this.small = this.join(this.chain(this.root.start, this.next))
  }

  read(item: Item): Uint8Array {
    this.room -= item.size
    if (this.room < 0) throw new MailError()
    if (item.size >= this.smallLimit) return this.join(this.chain(item.start, this.next)).subarray(0, item.size)
    const sectors = this.chain(item.start, this.smallNext)
    const result = new Uint8Array(sectors.length * this.smallSize)
    sectors.forEach((sector, index) => {
      const from = sector * this.smallSize
      result.set(this.small.subarray(from, from + this.smallSize), index * this.smallSize)
    })
    return result.subarray(0, item.size)
  }

  private sector(number: number): Uint8Array {
    const from = (number + 1) * this.sectorSize
    return this.bytes.subarray(from, from + this.sectorSize)
  }

  private join(sectors: number[]): Uint8Array {
    const result = new Uint8Array(sectors.length * this.sectorSize)
    sectors.forEach((sector, index) => result.set(this.sector(sector), index * this.sectorSize))
    return result
  }

  private numbers(sectors: number[]): Uint32Array {
    const bytes = this.join(sectors)
    const view = new DataView(bytes.buffer)
    return Uint32Array.from({ length: bytes.length / 4 }, (_, index) => view.getUint32(index * 4, true))
  }

  /** The sectors that say where each file goes on. The first 109 are in the header. */
  private tableSectors(): number[] {
    const most = Math.ceil(this.bytes.length / this.sectorSize)
    const sectors = Array.from({ length: 109 }, (_, index) => this.view.getUint32(76 + index * 4, true))
    let more = this.view.getUint32(68, true)
    for (let count = 0; more < LAST_SECTOR && count < most; count++) {
      const list = this.numbers([more])
      sectors.push(...list.subarray(0, -1))
      more = list.at(-1)!
    }
    return sectors.filter((sector) => sector < LAST_SECTOR).slice(0, most)
  }

  private chain(start: number, next: Uint32Array): number[] {
    const sectors: number[] = []
    for (let sector = start; sector < LAST_SECTOR; sector = next[sector]!) {
      // Outside the file, or a circle.
      if (sector >= next.length || sectors.length > next.length) throw new MailError()
      sectors.push(sector)
    }
    return sectors
  }

  private readFolders(bytes: Uint8Array): Item {
    const view = new DataView(bytes.buffer)
    const seen = new Set<number>()
    const count = bytes.length / 128
    const readItem = (index: number): Item => {
      const at = index * 128
      const length = Math.min(Math.max(view.getUint16(at + 64, true) - 2, 0), 62)
      return {
        name: new TextDecoder('utf-16le').decode(bytes.subarray(at, at + length)),
        kind: bytes[at + 66]!,
        start: view.getUint32(at + 116, true),
        size: view.getUint32(at + 120, true),
        children: new Map(),
      }
    }
    const root = readItem(0)
    if (root.kind !== ROOT) throw new MailError()
    // A list and not a function that calls itself, because a damaged file can go very deep.
    const waiting = [{ index: view.getUint32(76, true), parent: root }]
    for (let place = waiting.pop(); place; place = waiting.pop()) {
      const { index, parent } = place
      if (index === NONE || index >= count || seen.has(index)) continue
      seen.add(index)
      const item = readItem(index)
      parent.children.set(item.name.toLowerCase(), item)
      const at = index * 128
      waiting.push({ index: view.getUint32(at + 68, true), parent }, { index: view.getUint32(at + 72, true), parent })
      if (item.kind === STORAGE) waiting.push({ index: view.getUint32(at + 76, true), parent: item })
    }
    return root
  }
}

const ID = {
  subject: 0x0037, sentTime: 0x0039, sentForName: 0x0042, sentForAddress: 0x0065, sentForSmtp: 0x5d02,
  recipientKind: 0x0c15, senderName: 0x0c1a, senderAddress: 0x0c1f, senderSmtp: 0x5d01, showCc: 0x0e03, showTo: 0x0e04,
  receivedTime: 0x0e06, messageClass: 0x001a, text: 0x1000, rtf: 0x1009, html: 0x1013, name: 0x3001, address: 0x3003,
  data: 0x3701, shortName: 0x3704, method: 0x3705, longName: 0x3707, contentId: 0x3712, smtp: 0x39fe,
  htmlCodePage: 0x3fde, codePage: 0x3ffd,
}
const EMBEDDED_MESSAGE = 5
const CODE_PAGES: Record<number, string> = {
  932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 874: 'windows-874', 20866: 'koi8-r', 21866: 'koi8-u',
  50220: 'iso-2022-jp', 51932: 'euc-jp', 51949: 'euc-kr', 54936: 'gb18030', 65001: 'utf-8',
}

function decoderFor(page: number | undefined): TextDecoder {
  const isWindows = page && page >= 1250 && page <= 1258
  const name = isWindows ? `windows-${page}` : page && page > 28590 && page < 28606 ? `iso-8859-${page - 28590}` : CODE_PAGES[page ?? 0]
  try {
    return new TextDecoder(name ?? 'windows-1252')
  } catch {
    return new TextDecoder('windows-1252')
  }
}

const hex = (value: number) => value.toString(16).padStart(4, '0')

/** The settings of a message, a person or an attachment. */
class Properties {
  private readonly fixed = new Map<number, DataView>()

  constructor(
    private readonly file: CompoundFile,
    readonly item: Item,
    headerSize: number,
    private readonly outer?: Properties,
  ) {
    const list = item.children.get('__properties_version1.0')
    const bytes = list ? file.read(list) : new Uint8Array()
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    for (let at = headerSize; at + 16 <= bytes.length; at += 16) {
      this.fixed.set(view.getUint16(at + 2, true), new DataView(bytes.buffer, bytes.byteOffset + at + 8, 8))
    }
  }

  number(id: number): number | undefined {
    return this.fixed.get(id)?.getUint32(0, true)
  }

  date(id: number): Date | null {
    const value = this.fixed.get(id)?.getBigUint64(0, true)
    // In steps of 100 nanoseconds from the year 1601.
    return value ? new Date(Number(value / 10_000n) - 11_644_473_600_000) : null
  }

  part(id: number, type: string): Item | undefined {
    return this.item.children.get(`__substg1.0_${hex(id)}${type}`)
  }

  bytes(id: number): Uint8Array | undefined {
    const part = this.part(id, '0102')
    return part && this.file.read(part)
  }

  text(id: number): string {
    const wide = this.part(id, '001f')
    if (wide) return withoutEnd(new TextDecoder('utf-16le').decode(this.file.read(wide)))
    const narrow = this.part(id, '001e')
    return narrow ? withoutEnd(decoderFor(this.codePage()).decode(this.file.read(narrow))) : ''
  }

  codePage(): number | undefined {
    return this.number(ID.codePage) ?? this.number(ID.htmlCodePage) ?? this.outer?.codePage()
  }

  list(prefix: string): Properties[] {
    const items = [...this.item.children.values()].filter(({ name }) => name.toLowerCase().startsWith(prefix))
    items.sort((a, b) => (a.name < b.name ? -1 : 1))
    return items.map((item) => new Properties(this.file, item, 8, this))
  }
}

const withoutEnd = (text: string) => text.replace(/\0+$/, '')

/** Inside a company the address is a long path, which tells nothing. */
const isAddress = (text: string) => text.includes('@') && !text.startsWith('/')

function person(name: string, ...addresses: string[]): string {
  const address = addresses.find(isAddress)
  if (!address || name.includes(address)) return name || addresses.find(Boolean) || ''
  return name ? `${name} <${address}>` : address
}

const readPerson = (properties: Properties) =>
  person(properties.text(ID.name), properties.text(ID.smtp), properties.text(ID.address))

function readHtml(properties: Properties): string | null {
  const bytes = properties.bytes(ID.html)
  if (!bytes) return properties.text(ID.html) || null
  return decoderFor(properties.number(ID.htmlCodePage) ?? properties.codePage()).decode(bytes)
}

async function readMessage(file: CompoundFile, properties: Properties, depth: number): Promise<Mail> {
  const people = properties.list('__recip_version1.0_')
  const peopleOf = (kind: number, shown: number) =>
    people.filter((one) => one.number(ID.recipientKind) === kind).map(readPerson).filter(Boolean).join(', ') || properties.text(shown)
  const attachments: MailFile[] = []
  for (const one of properties.list('__attach_version1.0_')) {
    const attachment = await readAttachment(file, one, attachments.length + 1, depth)
    if (attachment) attachments.push(attachment)
  }
  const html = readHtml(properties)
  const text = properties.text(ID.text)
  return {
    subject: properties.text(ID.subject),
    from:
      person(properties.text(ID.sentForName), properties.text(ID.sentForSmtp), properties.text(ID.sentForAddress)) ||
      person(properties.text(ID.senderName), properties.text(ID.senderSmtp), properties.text(ID.senderAddress)),
    to: peopleOf(1, ID.showTo),
    cc: peopleOf(2, ID.showCc),
    date: properties.date(ID.sentTime) ?? properties.date(ID.receivedTime),
    html,
    text: html ? '' : text,
    attachments,
    isSealed: /\.smime$/i.test(properties.text(ID.messageClass)),
    hasOtherText: !html && !text.trim() && !!properties.part(ID.rtf, '0102'),
  }
}

async function readAttachment(file: CompoundFile, properties: Properties, number: number, depth: number): Promise<MailFile | null> {
  const id = properties.text(ID.contentId).replace(/[<>\s]/g, '')
  const name = properties.text(ID.longName) || properties.text(ID.shortName) || properties.text(ID.name)
  if (properties.number(ID.method) === EMBEDDED_MESSAGE) {
    const inner = properties.part(ID.data, '000d')
    if (!inner || depth >= MAX_DEPTH) return null
    const mail = await readMessage(file, new Properties(file, inner, 24, properties), depth + 1)
    return { id, file: await writeEml(mail, name.replace(/\.msg$/i, '') || mail.subject, number) }
  }
  const bytes = properties.bytes(ID.data)
  return bytes ? { id, file: mailFile(bytes, name, number) } : null
}

// --- A message inside a message ------------------------------------------

const lines = (base64: string) => base64.replace(/.{76}/g, '$&\r\n')
const encoded = (text: string) => toBase64(new TextEncoder().encode(text))
const word = (text: string) => `=?utf-8?B?${encoded(text)}?=`

/** Only the parts of a message can be taken from an Outlook file, so it is written as an ordinary email. */
async function writeEml(mail: Mail, name: string, number: number): Promise<File> {
  const boundary = `web-files-${crypto.randomUUID()}`
  const contents: string[] = []
  const add = (fields: string[], base64: string) =>
    contents.push(`--${boundary}\r\n${fields.join('\r\n')}\r\nContent-Transfer-Encoding: base64\r\n\r\n`, lines(base64), '\r\n')
  add([`Content-Type: text/${mail.html === null ? 'plain' : 'html'}; charset=utf-8`], encoded(mail.html ?? mail.text))
  for (const { file, id } of mail.attachments) {
    add(
      [
        'Content-Type: application/octet-stream',
        `Content-Disposition: attachment; filename*=utf-8''${encodeURIComponent(file.name)}`,
        ...(id ? [`Content-ID: <${id}>`] : []),
      ],
      toBase64(new Uint8Array(await file.arrayBuffer())),
    )
  }
  const fields = Object.entries({ From: mail.from, To: mail.to, Cc: mail.cc, Subject: mail.subject || ' ' })
    .flatMap(([field, value]) => (value ? [`${field}: ${word(value)}`] : []))
  if (mail.date) fields.push(`Date: ${mail.date.toUTCString()}`)
  const start = `${fields.join('\r\n')}\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="${boundary}"\r\n\r\n`
  return mailFile(new Blob([start, ...contents, `--${boundary}--\r\n`]), name, number, true)
}

export async function readOutlook(source: File): Promise<Mail> {
  const file = new CompoundFile(new Uint8Array(await source.arrayBuffer()))
  if (!file.root.children.has('__properties_version1.0')) throw new MailError()
  return readMessage(file, new Properties(file, file.root, 32), 0)
}
