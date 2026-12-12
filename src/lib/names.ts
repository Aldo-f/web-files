const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i
const FORBIDDEN = /[<>:"/\\|?*\u0000-\u001f]/

/** Windows treats names that only differ in case as the same file. */
export const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export function splitName(name: string): { base: string; extension: string } {
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return { base: name, extension: '' }
  return { base: name.slice(0, dot), extension: name.slice(dot) }
}

export const extensionOf = (name: string) => splitName(name).extension.slice(1).toLowerCase()

/** Returns why a name cannot be used, or null when it is fine. */
export function nameProblem(name: string): string | null {
  if (!name.trim()) return 'Enter a name.'
  if (FORBIDDEN.test(name)) return 'A name can’t contain < > : " / \\ | ? *'
  if (/[. ]$/.test(name)) return 'A name can’t end with a dot or a space.'
  if (WINDOWS_RESERVED.test(name)) return 'Windows reserves this name. Choose another one.'
  if (name.length > 255) return 'This name is too long.'
  return null
}

/** Turns a name from an untrusted archive into one Windows accepts. */
export function safeName(name: string): string {
  const cleaned = name.replace(new RegExp(FORBIDDEN, 'g'), '_').replace(/[. ]+$/, '') || '_'
  return WINDOWS_RESERVED.test(cleaned) ? `_${cleaned}` : cleaned
}

/** The names in a folder, compared the way Windows does. */
export class NameSet {
  private readonly names: Set<string>

  constructor(names: Iterable<string> = []) {
    this.names = new Set([...names].map((name) => name.toLowerCase()))
  }

  has = (name: string) => this.names.has(name.toLowerCase())

  /** Reserves a free name by adding a number: "photo.jpg" becomes "photo (2).jpg". */
  claim(name: string): string {
    const { base, extension } = splitName(name)
    let free = name
    for (let number = 2; this.has(free); number++) free = `${base} (${number})${extension}`
    this.names.add(free.toLowerCase())
    return free
  }
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = -1
  do {
    value /= 1024
    unit++
  } while (value >= 1023.95 && unit < units.length - 1)
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
export const formatDate = (date: Date) => dateFormat.format(date)
