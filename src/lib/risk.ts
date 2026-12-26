import { MemoryFolder, type Entry, type FileEntry } from './folders'
import { readHead } from './head'
import { extensionOf, splitName } from './names'
import { JPG_ENDINGS } from './preview'
import { DIRECTION } from './showName'

export type RiskReason =
  | 'hiddenDirection'
  | 'doubleExtension'
  | 'hiddenProgram'
  | 'unnamedProgram'
  | 'program'
  | 'script'
  | 'shortcut'
  | 'diskImage'
  | 'loader'
  | 'macros'
  | 'mismatch'

export interface Risk {
  /** 'danger' means the file pretends to be something else. */
  level: 'danger' | 'caution'
  reason: RiskReason
  /** The real type, when the contents don't match the name. */
  actual?: string
}

const set = (list: string) => new Set(list.split(' '))

const PROGRAMS = set(
  'exe com scr pif cpl msi msix msixbundle appx appinstaller dll sys ocx jar ' +
  'xll wll msp mst msu appxbundle jnlp application diagcab pkg')
const SCRIPTS = set(
  'bat cmd ps1 psm1 vbs vbe js jse wsf wsh hta sct reg msc ' +
  'vb chm hlp inf py pyw command')
const SHORTCUTS = set(
  'lnk url scf library-ms search-ms settingcontent-ms ' +
  'searchconnector-ms appref-ms website rdp desktop')
const DISK_IMAGES = set('iso img vhd vhdx dmg')
/** Documents that can hold programs, or fetch data that runs one. */
const LOADERS = set('one iqy slk')
const MACROS = set('docm dotm xlsm xltm xlam xlsb pptm potm ppam ppsm')
const HARMLESS_LOOKING =
  /\.(pdf|docx?|xlsx?|pptx?|od[tsp]|rtf|txt|csv|epub|eml|jpe?g|jpe|jfif|pjpeg|pjp|png|gif|webp|svg|hei[cf]|tiff?|bmp|mp[34]|m4[ab]|wav|aac|opus|oga|weba|mov|avi|mk[av]|zip|rar|7z|html?)\s*$/i

/** Characters that show as nothing or as an empty space. */
const BLANK = /[\s\p{Cf}\u115f\u1160\u2800\u3164\uffa0]/gu

type Type = 'exe' | 'elf' | 'pdf' | 'png' | 'jpg' | 'gif' | 'zip' | 'rar' | '7z' | 'gz' | 'ole' | 'rtf' | 'html'

const SIGNATURES: [Type, number[]][] = [
  ['exe', [0x4d, 0x5a]],
  ['elf', [0x7f, 0x45, 0x4c, 0x46]],
  ['pdf', [0x25, 0x50, 0x44, 0x46]],
  ['png', [0x89, 0x50, 0x4e, 0x47]],
  ['jpg', [0xff, 0xd8, 0xff]],
  ['gif', [0x47, 0x49, 0x46, 0x38]],
  ['zip', [0x50, 0x4b, 0x03, 0x04]],
  // An empty zip, and the first part of a split one.
  ['zip', [0x50, 0x4b, 0x05, 0x06]],
  ['zip', [0x50, 0x4b, 0x07, 0x08]],
  ['rar', [0x52, 0x61, 0x72, 0x21]],
  ['7z', [0x37, 0x7a, 0xbc, 0xaf]],
  ['gz', [0x1f, 0x8b]],
  ['ole', [0xd0, 0xcf, 0x11, 0xe0]],
  ['rtf', [0x7b, 0x5c, 0x72, 0x74, 0x66]],
]

const TYPE_NAMES: Record<Type, string> = {
  exe: 'EXE', elf: 'ELF', pdf: 'PDF', png: 'PNG', jpg: 'JPG', gif: 'GIF', zip: 'ZIP',
  rar: 'RAR', '7z': '7Z', gz: 'GZ', ole: 'Office / MSI', rtf: 'RTF', html: 'HTML',
}

/** What the contents may be for a given extension. Others are not checked. */
const EXPECTED: Record<string, Type[]> = {
  pdf: ['pdf'],
  ...Object.fromEntries(JPG_ENDINGS.map((ending) => [ending, ['jpg'] as Type[]])),
  png: ['png'], gif: ['gif'], webp: [], bmp: [], heic: [], heif: [], tif: [], tiff: [],
  zip: ['zip'], rar: ['rar'], '7z': ['7z'], gz: ['gz'], tgz: ['gz'],
  // Office wraps documents with a password in the older container format.
  docx: ['zip', 'ole'], xlsx: ['zip', 'ole'], pptx: ['zip', 'ole'],
  // Many programs export web pages or rich text under these older names.
  doc: ['ole', 'rtf', 'zip', 'html'], xls: ['ole', 'zip', 'html'], ppt: ['ole', 'zip'],
  mp3: [], mp4: [], mov: [], wav: [], mkv: [], mka: [], m4b: [], aac: [], opus: [], oga: [], weba: [], txt: [], csv: [],
}

/** Windows programs that are not named .exe but have the same contents. */
const EXE_CONTENTS = set('exe com scr pif cpl dll sys ocx drv efi mui ax acm tsp node pyd mun rll tlb winmd fon')

export const HEAD_LENGTH = 64

const BLANKS_AT_END = new RegExp(`(?:${BLANK.source}){4}$`, 'u')

const NAMED_REASONS: [RiskReason, Set<string>][] = [
  ['program', PROGRAMS],
  ['script', SCRIPTS],
  ['shortcut', SHORTCUTS],
  ['diskImage', DISK_IMAGES],
  ['loader', LOADERS],
]

export function nameRisk(name: string): Risk | null {
  if (DIRECTION.test(name)) return { level: 'danger', reason: 'hiddenDirection' }
  const extension = extensionOf(name)
  const { base } = splitName(name)
  const [reason] = NAMED_REASONS.find(([, extensions]) => extensions.has(extension)) ?? []
  if (reason) {
    const visible = base.replace(BLANK, '')
    // Many spaces push the real extension out of sight.
    const isHidden = HARMLESS_LOOKING.test(visible) || BLANKS_AT_END.test(base)
    return isHidden ? { level: 'danger', reason: 'doubleExtension' } : { level: 'caution', reason }
  }
  return MACROS.has(extension) ? { level: 'caution', reason: 'macros' } : null
}

export function detectType(head: Uint8Array): Type | null {
  const match = SIGNATURES.find(([, bytes]) => bytes.every((byte, index) => head[index] === byte))
  if (match) return match[0]
  const start = new TextDecoder().decode(head).trimStart().toLowerCase()
  return start.startsWith('<!doctype html') || start.startsWith('<html') ? 'html' : null
}

export function contentRisk(name: string, head: Uint8Array): Risk | null {
  const type = detectType(head)
  if (!type) return null
  const extension = extensionOf(name)
  const expected = Object.hasOwn(EXPECTED, extension) ? EXPECTED[extension] : undefined
  if (type === 'exe') {
    // Two letters can also start a normal text.
    if (EXE_CONTENTS.has(extension) || !head.includes(0)) return null
    return expected || HARMLESS_LOOKING.test(name)
      ? { level: 'danger', reason: 'hiddenProgram' }
      : { level: 'caution', reason: 'unnamedProgram' }
  }
  if (!expected || expected.includes(type)) return null
  return { level: 'caution', reason: 'mismatch', actual: TYPE_NAMES[type] }
}

const hasExpectedType = (name: string) => Object.hasOwn(EXPECTED, extensionOf(name))
const needsReading = (name: string) => !EXE_CONTENTS.has(extensionOf(name))

const OLD_OFFICE = set('doc dot xls xlt ppt pot pps')
const OLD_OFFICE_LIMIT = 5 * 1024 * 1024
/** Word and Excel keep macros in a part with this name, written with two bytes per letter. */
const MACRO_PART = [...'_VBA_PROJECT'].join('\0')
/** PowerPoint packs that part, but says in a record (VBAInfoAtom) that it is there. */
const MACRO_RECORD = /\x1f\0\xff\x03\x14\0{3}\x02\0{2}\x04\x0c\0{3}[^]{4}\x01\0{3}/

async function hasMacros(entry: FileEntry) {
  if ((entry.size ?? Infinity) > OLD_OFFICE_LIMIT) return false
  const contents = new TextDecoder('latin1').decode(await (await entry.read()).arrayBuffer())
  return contents.includes(MACRO_PART) || MACRO_RECORD.test(contents)
}

/** Kept, because an archive is checked again after every change in it. */
const checked = new WeakMap<FileEntry, Promise<Risk | null>>()

/** Checks the name, and the start of the contents when those can be read. */
export async function riskOf(entry: FileEntry): Promise<Risk | null> {
  const byName = nameRisk(entry.name)
  if (byName || !needsReading(entry.name)) return byName
  const reading = checked.get(entry) ?? readRisk(entry)
  checked.set(entry, reading)
  return reading.catch(() => {
    // It can be readable later, such as after unlocking.
    checked.delete(entry)
    return null
  })
}

async function readRisk(entry: FileEntry): Promise<Risk | null> {
  const head = await readHead(entry, HEAD_LENGTH)
  const risk = contentRisk(entry.name, head)
  if (risk || !OLD_OFFICE.has(extensionOf(entry.name)) || detectType(head) !== 'ole') return risk
  return (await hasMacros(entry)) ? { level: 'caution', reason: 'macros' } : null
}

export interface Finding {
  path: string
  risk: Risk
}

export interface RiskReport {
  /** Most dangerous first. */
  findings: Finding[]
  /** How many contents were checked, when there were too many to check them all. */
  checkedOnly: number | null
}

/** Reading the start of a file in a zip takes about 2.6 ms, so this takes 5 seconds at most. */
const CONTENT_CHECKS = 2000

/** Looks through items and everything below them. */
export async function findRisks(
  items: Entry[],
  readContents: boolean,
  limit = CONTENT_CHECKS,
): Promise<RiskReport> {
  const files: { path: string; entry: FileEntry; risk: Risk | null }[] = []
  const visit = async (entries: Entry[], path: string) => {
    for (const entry of entries) {
      if (entry.kind === 'directory') {
        await visit(await (await entry.open()).list(), `${path}${entry.name}/`)
        continue
      }
      files.push({ path: path + entry.name, entry, risk: nameRisk(entry.name) })
    }
  }
  await visit(items, '')
  const unread = readContents ? files.filter(({ entry, risk }) => !risk && needsReading(entry.name)) : []
  // These have the most to hide, so they go first when there are too many.
  unread.sort((a, b) => Number(hasExpectedType(b.entry.name)) - Number(hasExpectedType(a.entry.name)))
  for (const file of unread.slice(0, limit)) file.risk = await riskOf(file.entry)
  return {
    findings: files
      .flatMap(({ path, risk }) => (risk ? { path, risk } : []))
      .sort((a, b) => b.risk.level.localeCompare(a.risk.level)),
    checkedOnly: unread.length > limit ? limit : null,
  }
}

/** Copies the list without the files at these paths. Folders stay, also when they become empty. */
export async function leaveOut(items: Entry[], paths: Set<string>): Promise<Entry[]> {
  const copy = async (entries: Entry[], target: MemoryFolder, path: string) => {
    for (const entry of entries) {
      if (entry.kind === 'directory') {
        const folder = await target.createFolder(entry.name)
        await copy(await (await entry.open()).list(), folder, `${path}${entry.name}/`)
      } else if (!paths.has(path + entry.name)) await target.put(entry.name, entry)
    }
    return target.list()
  }
  return copy(items, new MemoryFolder(''), '')
}
