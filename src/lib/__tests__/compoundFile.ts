export interface Folder {
  [name: string]: Uint8Array | Folder
}

const SECTOR = 512
const SMALL = 64
const LIMIT = 4096
const END = 0xfffffffe
const NONE = 0xffffffff

interface Item {
  name: string
  kind: number
  contents?: Uint8Array
  child: number
  next: number
  start: number
  size: number
}

const isFile = (value: Uint8Array | Folder): value is Uint8Array => value instanceof Uint8Array

/** Makes a file in the older container format of Office, which Outlook uses for a saved message. */
export function compoundFile(root: Folder): Uint8Array {
  const items: Item[] = [{ name: 'Root Entry', kind: 5, child: NONE, next: NONE, start: END, size: 0 }]
  const addAll = (folder: Folder, parent: number) => {
    let last = NONE
    for (const [name, value] of Object.entries(folder)) {
      const index = items.push({
        name, kind: isFile(value) ? 2 : 1, contents: isFile(value) ? value : undefined,
        child: NONE, next: NONE, start: END, size: isFile(value) ? value.length : 0,
      }) - 1
      if (last === NONE) items[parent]!.child = index
      else items[last]!.next = index
      last = index
      if (!isFile(value)) addAll(value, index)
    }
  }
  addAll(root, 0)

  // The first sector is for the table, which has room for 128 sectors.
  const table: number[] = [0xfffffffd]
  const sectors: Uint8Array[] = []
  const smallTable: number[] = []
  const small: Uint8Array[] = []
  const store = (bytes: Uint8Array, size: number, next: number[], pieces: Uint8Array[]) => {
    if (!bytes.length) return END
    const start = next.length
    for (let from = 0; from < bytes.length; from += size) {
      const piece = new Uint8Array(size)
      piece.set(bytes.subarray(from, from + size))
      pieces.push(piece)
      next.push(from + size < bytes.length ? next.length + 1 : END)
    }
    return start
  }
  for (const item of items) {
    if (!item.contents) continue
    const isSmall = item.contents.length < LIMIT
    item.start = isSmall ? store(item.contents, SMALL, smallTable, small) : store(item.contents, SECTOR, table, sectors)
  }
  const numbers = (values: number[], length: number) => {
    const bytes = Buffer.alloc(length * 4, 0xff)
    values.forEach((value, index) => bytes.writeUInt32LE(value, index * 4))
    return bytes
  }
  const smallContents = Buffer.concat(small)
  items[0]!.start = store(smallContents, SECTOR, table, sectors)
  items[0]!.size = smallContents.length
  const smallStart = store(numbers(smallTable, Math.ceil(smallTable.length / 128) * 128), SECTOR, table, sectors)
  const folders = Buffer.concat(items.map((item) => {
    const bytes = Buffer.alloc(128)
    bytes.write(item.name, 0, 'utf16le')
    bytes.writeUInt16LE(item.name.length * 2 + 2, 64)
    bytes[66] = item.kind
    for (const [at, value] of [[68, NONE], [72, item.next], [76, item.child], [116, item.start], [120, item.size]] as const) bytes.writeUInt32LE(value, at)
    return bytes
  }))
  const foldersStart = store(folders, SECTOR, table, sectors)
  if (table.length > 128) throw new Error('Too large for this small writer')

  const header = Buffer.alloc(SECTOR, 0xff)
  header.fill(0, 0, 76)
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(header)
  for (const [at, value] of [[26, 3], [28, 0xfffe], [30, 9], [32, 6]] as const) header.writeUInt16LE(value, at)
  for (const [at, value] of [[44, 1], [48, foldersStart], [56, LIMIT], [60, smallStart], [64, 1], [68, END], [76, 0]] as const) {
    header.writeUInt32LE(value, at)
  }
  return new Uint8Array(Buffer.concat([header, numbers(table, 128), ...sectors]))
}
