// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import { fileEntry } from '../folders'
import { combine, fitsInPdf } from '../pdf'
import { nameRisk, riskOf } from '../risk'
import { isTiff, readTiff, TIFF_LIMIT, type TiffAnswer, type TiffRequest } from '../tiff'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const requests: TiffRequest[] = []
let answer: (request: TiffRequest) => TiffAnswer

class FakeWorker {
  onmessage?: (event: { data: TiffAnswer }) => void
  terminate() {}
  postMessage(request: TiffRequest) {
    requests.push(request)
    queueMicrotask(() => this.onmessage!({ data: answer(request) }))
  }
}
vi.mock('../tiff.worker?worker&inline', () => ({ default: FakeWorker }))
afterEach(() => void (requests.length = 0))

const file = new File(['scan'], 'a.tif')
const source = { name: 'a.tif', turn: 1, read: async () => file }

it('knows the names, and warns for a program with such a name', async () => {
  expect(['a.TIF', 'a.tiff', 'a.jpg'].map(isTiff)).toEqual([true, true, false])
  expect(fitsInPdf('a.tiff')).toBe(true)
  expect(nameRisk('scan.tif.exe')).toMatchObject({ level: 'danger' })
  const program = new File([new Uint8Array([0x4d, 0x5a, 0, 0])], 'scan.tif')
  expect(await riskOf(fileEntry(program))).toEqual({ level: 'danger', reason: 'hiddenProgram' })
})

it('puts every page in a PDF with its own size, and with the turn that was chosen', async () => {
  answer = ({ page }) => ({ status: 'done', blob: new Blob([PNG]), count: 3, density: page === 1 ? { across: 200, down: 400 } : null })
  const pages = (await PDFDocument.load(await (await combine([source], 'a.pdf')).arrayBuffer())).getPages()
  expect(requests.map(({ page }) => page)).toEqual([0, 1, 2])
  expect(pages.map((page) => page.getRotation().angle)).toEqual([90, 90, 90])
  expect(pages[1]!.getSize()).toEqual({ width: 72 / 200, height: 72 / 400 })
  expect(pages[0]!.getWidth()).toBeGreaterThan(500)
})

it('names the scan that can’t be put in a PDF, and leaves no pages out', async () => {
  answer = ({ page }) => (page === 1 ? { status: 'damaged' } : { status: 'done', blob: new Blob([PNG]), count: 3, density: null })
  await expect(combine([source], 'a.pdf')).rejects.toMatchObject({ problem: 'image' })
})

it('says why a scan can’t be read', async () => {
  answer = () => ({ status: 'unsupported' })
  await expect(readTiff({ file, page: 0 })).rejects.toMatchObject({ problem: 'unsupported' })
  const large = { size: TIFF_LIMIT + 1 } as Blob
  await expect(readTiff({ file: large, page: 0 })).rejects.toMatchObject({ problem: 'large' })
  expect(requests).toHaveLength(1)
})
