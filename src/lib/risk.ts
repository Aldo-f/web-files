import type { Entry, FileEntry } from './folders'
import { readHead } from './head'
import { extensionOf, splitName } from './names'

export type RiskReason =
  | 'hiddenDirection'
  | 'doubleExtension'
  | 'hiddenProgram'
  | 'program'
  | 'script'
  | 'shortcut'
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

const PROGRAMS = set('exe com scr pif cpl msi msix msixbundle appx appinstaller dll sys ocx jar')
const SCRIPTS = set('bat cmd ps1 psm1 vbs vbe js jse wsf wsh hta sct reg msc')
const SHORTCUTS = set('lnk url scf library-ms search-ms settingcontent-ms')
const MACROS = set('docm dotm xlsm xltm xlam xlsb pptm potm ppam ppsm')
const HARMLESS_LOOKING =
  /\.(pdf|docx?|xlsx?|pptx?|odt|rtf|txt|csv|jpe?g|png|gif|webp|mp[34]|mov|avi|zip|rar|7z|html?)\s*$/i
/** Characters that reverse the text direction, so "cod.exe" can look like "exe.doc". */
const DIRECTION = /[‪-‮⁦-⁩]/

type Type = 'exe' | 'elf' | 'pdf' | 'png' | 'jpg' | 'gif' | 'zip' | 'rar' | '7z' | 'gz' | 'ole' | 'rtf' | 'html'

const SIGNATURES: [Type, number[]][] = [
  ['exe', [0x4d, 0x5a]],
  ['elf', [0x7f, 0x45, 0x4c, 0x46]],
  ['pdf', [0x25, 0x50, 0x44, 0x46]],
  ['png', [0x89, 0x50, 0x4e, 0x47]],
  ['jpg', [0xff, 0xd8, 0xff]],
  ['gif', [0x47, 0x49, 0x46, 0x38]],
  ['zip', [0x50, 0x4b, 0x03, 0x04]],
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
  png: ['png'], jpg: ['jpg'], jpeg: ['jpg'], gif: ['gif'], webp: [], bmp: [],
  zip: ['zip'], rar: ['rar'], '7z': ['7z'], gz: ['gz'], tgz: ['gz'],
  // Office wraps documents with a password in the older container format.
  docx: ['zip', 'ole'], xlsx: ['zip', 'ole'], pptx: ['zip', 'ole'],
  // Many programs export web pages or rich text under these older names.
  doc: ['ole', 'rtf', 'zip', 'html'], xls: ['ole', 'zip', 'html'], ppt: ['ole', 'zip'],
  mp3: [], mp4: [], mov: [], wav: [], txt: [], csv: [],
}

/** Windows programs that are not named .exe but have the same contents. */
const EXE_CONTENTS = set('exe com scr pif cpl dll sys ocx drv efi mui ax acm tsp node pyd')

export const HEAD_LENGTH = 64

export function nameRisk(name: string): Risk | null {
  if (DIRECTION.test(name)) return { level: 'danger', reason: 'hiddenDirection' }
  const extension = extensionOf(name)
  const { base } = splitName(name)
  const reason = PROGRAMS.has(extension)
    ? 'program'
    : SCRIPTS.has(extension)
      ? 'script'
      : SHORTCUTS.has(extension)
        ? 'shortcut'
        : null
  if (reason) {
    // Many spaces push the real extension out of sight.
    const isHidden = HARMLESS_LOOKING.test(base) || /\s{4,}$/.test(base)
    return isHidden ? { level: 'danger', reason: 'doubleExtension' } : { level: 'caution', reason }
  }
  return MACROS.has(extension) ? { level: 'caution', reason: 'macros' } : null
}

function detectType(head: Uint8Array): Type | null {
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
    // Two letters can also start a normal text, so only judge names that are checked.
    return expected && !EXE_CONTENTS.has(extension) && head.includes(0)
      ? { level: 'danger', reason: 'hiddenProgram' }
      : null
  }
  if (!expected || expected.includes(type)) return null
  return { level: 'caution', reason: 'mismatch', actual: TYPE_NAMES[type] }
}

const hasExpectedType = (name: string) => Object.hasOwn(EXPECTED, extensionOf(name))

/** Checks the name, and the start of the contents when those can be read. */
export async function riskOf(entry: FileEntry): Promise<Risk | null> {
  const byName = nameRisk(entry.name)
  if (byName || !hasExpectedType(entry.name)) return byName
  const head = await readHead(entry, HEAD_LENGTH).catch(() => null)
  return head && contentRisk(entry.name, head)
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
  const unread = readContents ? files.filter(({ entry, risk }) => !risk && hasExpectedType(entry.name)) : []
  for (const file of unread.slice(0, limit)) file.risk = await riskOf(file.entry)
  return {
    findings: files
      .flatMap(({ path, risk }) => (risk ? { path, risk } : []))
      .sort((a, b) => b.risk.level.localeCompare(a.risk.level)),
    checkedOnly: unread.length > limit ? limit : null,
  }
}
