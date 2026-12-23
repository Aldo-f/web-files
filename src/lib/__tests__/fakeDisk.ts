type Step = 'getFile' | 'create' | 'write' | 'close' | 'remove'

interface FileNode {
  kind: 'file'
  name: string
  bytes: Uint8Array<ArrayBuffer>
  modified: number
}

interface FolderNode {
  kind: 'directory'
  name: string
  children: Map<string, DiskNode>
}

type DiskNode = FileNode | FolderNode

/** Chromium leaves these out when it lists a folder, but they are on the disk. */
const HIDDEN = /\.(dll|ini|lnk)$/i

const missing = () => new DOMException('Not found', 'NotFoundError')
const wrongKind = () => new DOMException('Wrong kind', 'TypeMismatchError')
const folderNode = (name: string): FolderNode => ({ kind: 'directory', name, children: new Map() })

/**
 * A disk in memory with the File System Access API. Names ignore case, as on Windows,
 * and `fail` makes one step go wrong.
 */
export class FakeDisk {
  readonly tree = folderNode('disk')
  permission: PermissionState = 'granted'
  answer: PermissionState = 'granted'
  /** The browser refuses to ask when the last click is too long ago. */
  isTooLate = false
  private readonly failures = new Map<string, string>()

  get root(): FileSystemDirectoryHandle {
    return new FakeFolderHandle(this, this.tree) as unknown as FileSystemDirectoryHandle
  }

  /** Lets a step fail for every file with this name, with the given kind of error. */
  fail(step: Step, name: string, error: string) {
    this.failures.set(`${step} ${name.toLowerCase()}`, error)
  }

  repair() {
    this.failures.clear()
  }

  check(step: Step, name: string) {
    const error = this.failures.get(`${step} ${name.toLowerCase()}`)
    if (error) throw new DOMException(`${step} failed`, error)
  }

  /** Puts a file on the disk without the app, as another program would. */
  write(path: string, content: string, modified = Date.UTC(2026, 0, 2)) {
    const parts = path.split('/')
    const name = parts.pop()!
    const folder = parts.reduce((parent, part) => {
      const child = parent.children.get(part.toLowerCase()) ?? folderNode(part)
      if (child.kind !== 'directory') throw wrongKind()
      parent.children.set(part.toLowerCase(), child)
      return child
    }, this.tree)
    const bytes = new TextEncoder().encode(content)
    folder.children.set(name.toLowerCase(), { kind: 'file', name, bytes, modified })
  }

  /** Everything on the disk by path, hidden files included. Folders end with a slash. */
  contents(): Record<string, string> {
    const found: Record<string, string> = {}
    const visit = (folder: FolderNode, path: string) => {
      for (const child of folder.children.values()) {
        if (child.kind === 'file') found[path + child.name] = new TextDecoder().decode(child.bytes)
        else {
          if (!child.children.size) found[`${path}${child.name}/`] = ''
          visit(child, `${path}${child.name}/`)
        }
      }
    }
    visit(this.tree, '')
    return found
  }
}

class FakeHandle {
  constructor(
    protected readonly disk: FakeDisk,
    readonly node: DiskNode,
  ) {}

  get kind() {
    return this.node.kind
  }

  get name() {
    return this.node.name
  }

  async isSameEntry(other: FakeHandle) {
    return other.node === this.node
  }

  async queryPermission() {
    return this.disk.permission
  }

  async requestPermission() {
    if (this.disk.isTooLate) throw new DOMException('User activation is required', 'SecurityError')
    return (this.disk.permission = this.disk.answer)
  }
}

class FakeFileHandle extends FakeHandle {
  declare readonly node: FileNode

  async getFile() {
    this.disk.check('getFile', this.name)
    return new File([this.node.bytes], this.name, { lastModified: this.node.modified })
  }

  /** Like the browser, this fills a temporary file that replaces the real one on close. */
  async createWritable() {
    this.disk.check('create', this.name)
    const parts: Uint8Array<ArrayBuffer>[] = []
    return new WritableStream<Uint8Array<ArrayBuffer>>({
      write: (part) => {
        this.disk.check('write', this.name)
        parts.push(part.slice())
      },
      close: async () => {
        this.disk.check('close', this.name)
        this.node.bytes = new Uint8Array(await new Blob(parts).arrayBuffer())
        this.node.modified = Date.now()
      },
    })
  }
}

class FakeFolderHandle extends FakeHandle {
  declare readonly node: FolderNode

  async *values() {
    for (const child of [...this.node.children.values()]) {
      if (!HIDDEN.test(child.name)) yield this.handleOf(child)
    }
  }

  async *keys() {
    for await (const child of this.values()) yield child.name
  }

  getFileHandle(name: string, options?: { create?: boolean }) {
    return this.get(name, options, () => ({
      kind: 'file',
      name,
      bytes: new Uint8Array(),
      modified: Date.now(),
    }))
  }

  getDirectoryHandle(name: string, options?: { create?: boolean }) {
    return this.get(name, options, () => folderNode(name))
  }

  async removeEntry(name: string, options?: { recursive?: boolean }) {
    this.disk.check('remove', name)
    const node = this.node.children.get(name.toLowerCase())
    if (!node) throw missing()
    if (node.kind === 'directory' && node.children.size && !options?.recursive) {
      throw new DOMException('Not empty', 'InvalidModificationError')
    }
    this.node.children.delete(name.toLowerCase())
  }

  async resolve(other: FakeHandle): Promise<string[] | null> {
    const search = (node: DiskNode, path: string[]): string[] | null => {
      if (node === other.node) return path
      if (node.kind === 'file') return null
      for (const child of node.children.values()) {
        const found = search(child, [...path, child.name])
        if (found) return found
      }
      return null
    }
    return search(this.node, [])
  }

  private handleOf(node: DiskNode) {
    return node.kind === 'file'
      ? new FakeFileHandle(this.disk, node)
      : new FakeFolderHandle(this.disk, node)
  }

  private async get(name: string, options: { create?: boolean } | undefined, make: () => DiskNode) {
    const wanted = make()
    let node = this.node.children.get(name.toLowerCase())
    if (!node) {
      if (!options?.create) throw missing()
      node = wanted
      this.node.children.set(name.toLowerCase(), node)
    }
    if (node.kind !== wanted.kind) throw wrongKind()
    return this.handleOf(node)
  }
}
