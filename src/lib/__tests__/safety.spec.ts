// @vitest-environment node
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { IDBFactory } from 'fake-indexeddb'
import { JSDOM } from 'jsdom'
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArchiveError, openArchive } from '../archives'
import { checksum, ChecksumError, type Algorithm } from '../checksum'
import { fileEntry, type FileEntry } from '../folders'
import { OfficeTooLargeError, readDocument } from '../office'
import { readText, TEXT_LIMIT } from '../preview'
import { contentRisk, nameRisk } from '../risk'
import type { UnpackResult } from '../sevenZip'
import { blamesPassword } from '../sevenZipLog'
import { forgetFolder, loadFolders, saveFolder } from '../storage'
import { ZipArchive } from '../zip'

const fakes = vi.hoisted(() => ({ html: '', unpacked: null as unknown, terminated: 0 }))

vi.mock('mammoth', () => ({ default: { convertToHtml: async () => ({ value: fakes.html }) } }))
vi.mock('dompurify', async (original) => {
  const { default: create } = await original<typeof import('dompurify')>()
  return { default: create(new JSDOM('').window) }
})
vi.mock('../sevenZip.worker?worker&inline', () => ({
  default: class {
    onmessage?: (event: { data: unknown }) => void
    postMessage() {
      if (fakes.unpacked) queueMicrotask(() => this.onmessage?.({ data: fakes.unpacked }))
    }
    terminate() {
      fakes.terminated++
    }
  },
}))

const { DOMParser, XMLSerializer, Element } = new JSDOM('').window
Object.assign(globalThis, { DOMParser, XMLSerializer, Element })

async function makeZip(files: Record<string, string>, options = {}): Promise<File> {
  const writer = new ZipWriter(new BlobWriter(), options)
  for (const [name, content] of Object.entries(files)) await writer.add(name, new TextReader(content))
  return new File([await writer.close()], 'test.zip')
}

describe('Word preview', () => {
  it('removes everything that can run, load or send something', async () => {
    fakes.html =
      '<p onclick="x()">Text</p><script>x()</script><iframe src="https://example.com"></iframe>' +
      '<form action="https://example.com"><input name="a"></form><style>p{}</style>' +
      '<a href="https://example.com">link</a><img src="https://example.com/a.png">' +
      '<img src="data:image/png;base64,AAAA">'
    const { html } = await readDocument(await makeZip({ 'word/document.xml': '<x/>' }))
    expect(html).toContain('<p>Text</p>')
    expect(html).toContain('data:image/png;base64,AAAA')
    expect(html).not.toMatch(/script|iframe|form|input|style|onclick|href|example\.com/)
  })

  it('refuses a small file that unpacks to an enormous one', async () => {
    const open = vi.spyOn(ZipArchive, 'open')
    const zip = await ZipArchive.open(await makeZip({ 'a.xml': 'a' }))
    zip.root.add([], { ...fileEntry(new File([], 'bomb.xml')), size: 151 * 1024 * 1024 })
    open.mockResolvedValue(zip)
    await expect(readDocument(new File([], 'a.docx'))).rejects.toBeInstanceOf(OfficeTooLargeError)
    open.mockRestore()
  })
})

describe('messages of 7-Zip', () => {
  const NAME = '/wrong password.7z'

  it.each([
    'ERROR: Wrong password',
    'ERROR: Wrong password : a.txt',
    'ERROR: Data Error in encrypted file. Wrong password? : a.txt',
    'ERROR: CRC Failed in encrypted file. Wrong password? : a.txt',
    `ERROR: ${NAME} : Cannot open encrypted archive. Wrong password?`,
    'Cannot open encrypted archive. Wrong password?',
  ])('ask for a password: %s', (message) => {
    expect(blamesPassword(`Extracting archive: ${NAME}\n--\n${message}\n`, NAME)).toBe(true)
  })

  it.each([
    `ERROR: ${NAME} : ${NAME}\nOpen ERROR: Cannot open the file as [7z] archive`,
    `ERROR: ${NAME}\n${NAME}\nOpen ERROR: Cannot open the file as [7z] archive`,
    'ERROR: Data Error : Wrong password.txt',
    'ERROR: CRC Failed : notes. Wrong password.txt',
  ])('do not blame the password for a name: %s', (message) => {
    expect(blamesPassword(`Extracting archive: ${NAME}\n--\n${message}\n`, NAME)).toBe(false)
  })
})

describe('archives read by 7-Zip', () => {
  const answer = (result: UnpackResult) => (fakes.unpacked = result)
  const archive = new File(['x'], 'a.7z')

  it('get safe names', async () => {
    const file = new File(['x'], 'con.txt')
    answer({ status: 'done', links: 0, failed: [], files: [{ path: ['a:b', 'con.txt'], file }], folders: [['nul']] })
    const { root } = await openArchive(archive, 'a.7z')
    expect((await root.names()).sort()).toEqual(['_nul', 'a_b'])
    expect(await root.descend(['a_b']).names()).toEqual(['_con.txt'])
  })

  it.each(['password', 'large', 'damaged'] as const)('report %s', async (status) => {
    answer({ status })
    const error = await openArchive(archive, 'a.7z').catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(ArchiveError)
    expect(error).toMatchObject({ problem: status })
  })

  it('are refused at once without WebAssembly, and no worker is started', async () => {
    const before = fakes.terminated
    vi.stubGlobal('WebAssembly', undefined)
    await expect(openArchive(archive, 'a.7z')).rejects.toMatchObject({ problem: 'unavailable' })
    const zip = await openArchive(await makeZip({ 'a.txt': 'a' }), 'a.zip')
    vi.unstubAllGlobals()
    expect(await zip.root.names()).toEqual(['a.txt'])
    expect(fakes.terminated).toBe(before)
  })

  it('always get an answer from the worker', async () => {
    const postMessage = vi.fn()
    const worker: { postMessage: typeof postMessage; onmessage?(event: unknown): Promise<void> } = { postMessage }
    vi.stubGlobal('self', worker)
    await import('../sevenZip.worker')
    const data = { file: archive, name: 'a.7z', password: '', limit: 1000 }
    await worker.onmessage!({ data })
    expect(postMessage).toHaveBeenLastCalledWith({ status: 'damaged' })
    vi.stubGlobal('WebAssembly', undefined)
    await worker.onmessage!({ data })
    vi.unstubAllGlobals()
    expect(postMessage).toHaveBeenLastCalledWith({ status: 'unavailable' })
  })

  it('stop unpacking when that is cancelled', async () => {
    // Never answers.
    fakes.unpacked = null
    const before = fakes.terminated
    const controller = new AbortController()
    const opening = openArchive(archive, 'a.7z', { password: 'pass', signal: controller.signal })
    setTimeout(() => controller.abort(), 10)
    await expect(opening).rejects.toMatchObject({ name: 'AbortError' })
    expect(fakes.terminated).toBe(before + 1)
  })

  it('are refused above the size limit, without reading them', async () => {
    const large = new File(['x'], 'a.7z')
    Object.defineProperty(large, 'size', { value: 500 * 1024 * 1024 + 1 })
    answer({ status: 'done', links: 0, failed: [], files: [], folders: [] })
    await expect(openArchive(large, 'a.7z')).rejects.toMatchObject({ problem: 'large' })
  })
})

describe('zips', () => {
  const only = async (zip: ZipArchive) => (await zip.root.list())[0] as FileEntry

  describe('with a difference between the two descriptions of a file', () => {
    const UTF8 = 0x800
    const DATA_AFTER = 0x8

    /** Changes the flags of a.txt in the list at the end of the zip, and maybe a size before its contents. */
    async function changed(flags: number, { name = 'a.txt', size = 0, password = '' } = {}) {
      const zip = await makeZip({ [name]: 'good text' }, { level: 0, dataDescriptor: false, password: password || undefined })
      const bytes = Buffer.from(await zip.arrayBuffer())
      const listed = bytes.indexOf('PK\x01\x02', 'latin1') + 8
      bytes.writeUInt16LE(bytes.readUInt16LE(listed) ^ flags, listed)
      bytes.writeUInt32LE(bytes.readUInt32LE(22) + size, 22)
      return bytes
    }
    const open = (bytes: Buffer) => ZipArchive.open(new File([bytes as Buffer<ArrayBuffer>], 'a.zip'))

    it('open when only the kind of letters in a plain name differs', async () => {
      const file = await only(await open(await changed(UTF8)))
      expect(await (await file.read()).text()).toBe('good text')
      const chunks: Uint8Array[] = []
      await file.writeTo(new WritableStream({ write: (chunk) => void chunks.push(chunk) }))
      expect(Buffer.concat(chunks).toString()).toBe('good text')
    })

    it('open with a password too', async () => {
      const zip = await open(await changed(UTF8, { password: 'pass' }))
      expect(await zip.unlock('wrong')).toBe('wrong')
      expect(await zip.unlock('pass')).toBe('open')
      expect(await (await (await only(zip)).read()).text()).toBe('good text')
    })

    it('are still refused when it can matter', async () => {
      const damaged = await changed(UTF8)
      damaged.write('evil', damaged.indexOf('good text'))
      const refused = [
        damaged,
        await changed(DATA_AFTER),
        await changed(UTF8 | DATA_AFTER),
        await changed(0, { size: 1 }),
        await changed(UTF8, { size: 1 }),
        await changed(UTF8, { name: 'é.txt' }),
      ]
      for (const bytes of refused) await expect((await only(await open(bytes))).read()).rejects.toThrow()
    })
  })

  it('refuse damaged contents', async () => {
    const bytes = Buffer.from(await (await makeZip({ 'a.txt': 'good text' }, { level: 0 })).arrayBuffer())
    bytes.write('evil', bytes.indexOf('good text'))
    const zip = await ZipArchive.open(new File([bytes], 'a.zip'))
    await expect((await only(zip)).read()).rejects.toThrow()
  })

  it('keep the date of each file when saved', async () => {
    const lastModDate = new Date(2020, 1, 3, 4, 5, 6)
    const zip = await ZipArchive.open(await makeZip({ 'a.txt': 'a' }, { lastModDate }))
    const saved = await ZipArchive.open(await (await zip.toFile()).read())
    expect((await only(saved)).modified).toEqual(lastModDate)
  })

  it('stay unlocked after saving', async () => {
    const zip = await ZipArchive.open(await makeZip({ 'a.txt': 'a' }, { password: 'pass' }))
    await zip.unlock('pass')
    const saved = await ZipArchive.open(await (await zip.toFile()).read())
    expect(saved.locked).toBe(true)
    saved.unlockLike(zip)
    expect(saved.locked).toBe(false)
    expect(await (await (await only(saved)).read()).text()).toBe('a')
  })
})

describe('text', () => {
  it('is only editable when all of it is shown', async () => {
    const read = (length: number) => readText(new File(['a'.repeat(length)], 'a.txt'))
    expect((await read(TEXT_LIMIT)).viewOnly).toBeNull()
    const cut = await read(TEXT_LIMIT + 1)
    expect(cut.viewOnly).toBe('large')
    expect(cut.text).toHaveLength(TEXT_LIMIT)
  })

  const read = (...bytes: number[]) => readText(new File([new Uint8Array(bytes)], 'a.txt'))
  const wide = (text: string) => [...Buffer.from(text, 'utf16le')]
  const swapped = (text: string) => [...Buffer.from(text, 'utf16le').swap16()]

  it.each([
    ['UTF-16LE', wide],
    ['UTF-16BE', swapped],
  ])('in %s without a mark is readable, but not editable', async (_, encode) => {
    for (const text of ['hello\r\nthere\r\n', 'caf\u00e9 \u20ac5 \u2013 one']) {
      const content = await read(...encode(text))
      expect(content.text).toBe(text)
      expect(content.viewOnly).toBe('encoding')
    }
  })

  it('with a zero in it is not editable', async () => {
    expect((await read(0x61, 0, 0x62, 0x63, 0x64, 0x65)).viewOnly).toBe('encoding')
    expect((await read(0, 0, 0, 0)).viewOnly).toBe('encoding')
    expect((await read(0xe9, 0, 0x62, 0x63, 0x64, 0x65)).viewOnly).toBe('encoding')
  })

  it('in UTF-8 stays editable', async () => {
    const text = 'caf\u00e9 \u20ac5 \u4f60\u597d \ud83d\ude00\r\n'
    const content = await read(...Buffer.from(text))
    expect(content.text).toBe(text)
    expect(content.viewOnly).toBeNull()
  })
})

describe('checksums', () => {
  it('gives the page a turn in between, and stops in the middle of a large part', async () => {
    let now = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 30))
    const content = new Uint8Array(8 * 1024 * 1024)
    const entry: FileEntry = {
      ...fileEntry(new File([content], 'a')),
      writeTo: async (target) => target.getWriter().write(content),
    }
    const parts: number[] = []
    const value = await checksum(entry, 'SHA-256', { onProgress: (part) => parts.push(part) })
    expect(value).toBe(createHash('sha256').update(content).digest('hex'))
    expect(parts).toEqual([0.25, 0.5, 0.75, 1])

    const controller = new AbortController()
    const onProgress = vi.fn(() => controller.abort())
    await expect(checksum(entry, 'SHA-256', { signal: controller.signal, onProgress })).rejects.toThrow()
    expect(onProgress).toHaveBeenCalledTimes(1)
    clock.mockRestore()
  })

  it.each([
    ['MD5', 'md5'],
    ['SHA-1', 'sha1'],
    ['SHA-256', 'sha256'],
    ['SHA-512', 'sha512'],
  ] as [Algorithm, string][])('%s matches another program', async (algorithm, other) => {
    const content = 'web files '.repeat(20_000)
    const expected = createHash(other).update(content).digest('hex')
    expect(await checksum(fileEntry(new File([content], 'a')), algorithm)).toBe(expected)
  })
})

describe('checksums without WebAssembly', () => {
  beforeEach(() => vi.stubGlobal('WebAssembly', undefined))
  afterEach(() => vi.unstubAllGlobals())
  const content = 'web files '.repeat(20_000)

  it.each([
    ['SHA-1', 'sha1'],
    ['SHA-256', 'sha256'],
    ['SHA-384', 'sha384'],
    ['SHA-512', 'sha512'],
  ] as [Algorithm, string][])('%s is calculated by the browser', async (algorithm, other) => {
    const expected = createHash(other).update(content).digest('hex')
    expect(await checksum(fileEntry(new File([content], 'a')), algorithm)).toBe(expected)
  })

  it('says why MD5 and a large file are not possible', async () => {
    const entry = fileEntry(new File([content], 'a'))
    await expect(checksum(entry, 'MD5')).rejects.toEqual(new ChecksumError('algorithm'))
    const read = vi.fn(entry.read)
    const large = { ...entry, size: 501 * 1024 * 1024, read }
    await expect(checksum(large, 'SHA-256')).rejects.toEqual(new ChecksumError('large'))
    expect(read).not.toHaveBeenCalled()
  })
})

describe('suspicious files', () => {
  it('include shortcuts and other contents named .jpg', () => {
    expect(nameRisk('photos.lnk')).toEqual({ level: 'caution', reason: 'shortcut' })
    expect(nameRisk('photo.jpg.lnk')).toEqual({ level: 'danger', reason: 'doubleExtension' })
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])
    expect(contentRisk('photo.jpg', jpg)).toBeNull()
    expect(contentRisk('scan.pdf', jpg)).toMatchObject({ reason: 'mismatch', actual: 'JPG' })
  })
})

describe('remembered folders', () => {
  beforeEach(() => vi.stubGlobal('indexedDB', new IDBFactory()))

  it('are saved, replaced and forgotten', async () => {
    const handle = (name: string) => ({ name }) as unknown as FileSystemDirectoryHandle
    await saveFolder({ id: '1', handle: handle('a') })
    await saveFolder({ id: '2', handle: handle('b') })
    await saveFolder({ id: '1', handle: handle('c') })
    expect(await loadFolders()).toEqual([
      { id: '1', handle: { name: 'c' } },
      { id: '2', handle: { name: 'b' } },
    ])
    await forgetFolder('1')
    expect((await loadFolders()).map(({ id }) => id)).toEqual(['2'])
  })
})

describe('service worker', () => {
  type Handler = (event: Record<string, unknown>) => void
  const SCOPE = 'https://site.test/web-files/'
  const CURRENT = 'web-files:/web-files/#new'
  const source = readFileSync('src/serviceWorker.js', 'utf8').replace('__VERSION__', 'new')

  /** Runs the worker with stored pages per version, and a network that can be down. */
  function start(versions: Record<string, string>, fetch: () => Promise<Response>) {
    const handlers: Record<string, Handler> = {}
    const names = Object.keys(versions)
    const stored = (name: string) => (versions[name] ? new Response(versions[name]) : undefined)
    const caches = {
      keys: async () => [...names],
      open: async (name: string) => ({
        match: async () => stored(name),
        keys: async () => (versions[name] ? [{ url: versions[name] }] : []),
      }),
      delete: async (name: string) => names.splice(names.indexOf(name), 1),
      match: async () => undefined,
    }
    const self = {
      addEventListener: (type: string, handler: Handler) => (handlers[type] = handler),
      clients: { claim: async () => {} },
      registration: { scope: SCOPE },
    }
    const location = { origin: 'https://site.test' }
    new Function('self', 'caches', 'fetch', 'location', source)(self, caches, fetch, location)
    return { handlers, names }
  }

  async function request(worker: ReturnType<typeof start>, mode: string) {
    let response: Promise<Response> | undefined
    worker.handlers.fetch!({
      request: { method: 'GET', url: 'https://site.test/', mode },
      respondWith: (value: Promise<Response>) => (response = value),
    })
    return (await response!).text()
  }

  it('shows the newest page, and the stored one without a connection', async () => {
    const online = start({ [CURRENT]: 'stored' }, async () => new Response('newest'))
    expect(await request(online, 'navigate')).toBe('newest')
    const offline = start({ [CURRENT]: 'stored' }, () => Promise.reject(new TypeError()))
    expect(await request(offline, 'navigate')).toBe('stored')
  })

  it('loads what is not stored from the network', async () => {
    const worker = start({}, async () => new Response('network'))
    expect(await request(worker, 'no-cors')).toBe('network')
  })

  async function namesAfterUpdate(versions: Record<string, string>) {
    const { handlers, names } = start(versions, async () => new Response())
    let done: Promise<unknown> | undefined
    handlers.activate!({ waitUntil: (work: Promise<unknown>) => (done = work) })
    await done
    return names
  }

  it('keeps this version, the previous one with files and storage of others', async () => {
    const own = 'web-files:/web-files/#'
    const others = { other: '', 'web-files:/#1': SCOPE, 'web-files:/web-files/-beta/#1': SCOPE }
    expect(
      await namesAfterUpdate({ [`${own}1`]: SCOPE, [`${own}2`]: SCOPE, ...others, [`${own}failed`]: '', [CURRENT]: SCOPE }),
    ).toEqual([`${own}2`, ...Object.keys(others), CURRENT])
  })

  it('cleans up its own versions with an old name, but not those of another copy', async () => {
    const versions = {
      'web-files-1': SCOPE,
      'web-files-2': 'https://site.test/beta/',
      'web-files-3': SCOPE,
      [CURRENT]: SCOPE,
    }
    expect(await namesAfterUpdate(versions)).toEqual(['web-files-2', 'web-files-3', CURRENT])
  })
})
