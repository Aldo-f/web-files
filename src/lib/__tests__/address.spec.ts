import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { download } from '../download'
import { previewType, previewUrl } from '../preview'

const PAGE_TYPES = ['image/svg+xml', 'text/html', 'application/xhtml+xml', 'text/xml', 'application/xml', 'text/xsl']
const NAMES = ['a.svg', 'a.html', 'a.htm', 'a.xml', 'a.jpg', 'a.png', 'a.gif', 'a.pdf', 'a.mp4', 'a.mp3']
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

const createObjectURL = vi.fn<(file: Blob) => string>(() => 'blob:site')
const blobTypes = () => createObjectURL.mock.calls.map(([file]) => file.type)
const fileOf = (type: string, content = '<x/>') => new File([content], 'a', { type })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  Object.assign(URL, { createObjectURL, revokeObjectURL: () => {} })
})
afterEach(() => {
  createObjectURL.mockClear()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('addresses of files', () => {
  it.each(PAGE_TYPES)('never belong to the site for %s', async (type) => {
    expect(await previewUrl(fileOf(type))).toBe(`data:${type};base64,${btoa('<x/>')}`)
    expect(createObjectURL).not.toHaveBeenCalled()
    download(fileOf(type))
    expect(blobTypes()).toEqual(['application/octet-stream'])
  })

  it.each(NAMES)('have a safe type for the preview of %s', async (name) => {
    await previewUrl(fileOf(previewType(name)!.mime))
    expect(blobTypes().filter((type) => /html|xml/.test(type))).toEqual([])
  })

  it('keep the type of other files', async () => {
    expect(await previewUrl(fileOf('image/png'))).toBe('blob:site')
    download(fileOf(DOCX))
    expect(blobTypes()).toEqual(['image/png', DOCX])
  })

  it('are only made in the two checked places', () => {
    const sources = import.meta.glob<string>('/src/**/*.{ts,vue}', { query: '?raw', import: 'default', eager: true })
    const places = Object.keys(sources).filter(
      (path) => !path.includes('__tests__') && sources[path]!.includes('createObjectURL'),
    )
    expect(places.sort()).toEqual(['/src/lib/download.ts', '/src/lib/preview.ts'])
  })
})
