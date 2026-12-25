// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HEIC, HEIC_TURNED, HEIC_WIDE } from '../../../e2e/heicFiles'
import { HEIC_LIMIT, heicToJpeg, isHeic, isWideColor, type HeicAnswer, type HeicRequest } from '../heic'
import { nameRisk, riskOf } from '../risk'
import { fileEntry } from '../folders'

const workers: FakeWorker[] = []
class FakeWorker {
  onmessage?: (event: { data: HeicAnswer }) => void
  onerror?: () => void
  requests: HeicRequest[] = []
  terminate = vi.fn()
  constructor() {
    workers.push(this)
  }
  postMessage(request: HeicRequest) {
    this.requests.push(request)
  }
  answer(data: HeicAnswer) {
    this.onmessage!({ data })
  }
}
vi.mock('../heic.worker?worker&inline', () => ({ default: FakeWorker }))

it('knows the colors of an iPhone', () => {
  expect([HEIC, HEIC_TURNED, HEIC_WIDE].map((file) => isWideColor(file))).toEqual([false, false, true])
  const profile = Buffer.from([...'Display P3'].map((character) => `\0${character}`).join(''), 'latin1')
  expect(isWideColor(Buffer.concat([Buffer.from('colrprof'), profile]))).toBe(true)
})

it('knows the names, and warns for a program with such a name', async () => {
  expect(['a.HEIC', 'a.heif', 'a.jpg'].map(isHeic)).toEqual([true, true, false])
  expect(nameRisk('photo.heif.exe')).toEqual({ level: 'danger', reason: 'doubleExtension' })
  const program = new File([new Uint8Array([0x4d, 0x5a, 0, 0])], 'photo.heic')
  expect(await riskOf(fileEntry(program))).toEqual({ level: 'danger', reason: 'hiddenProgram' })
})

describe('the worker', () => {
  const file = new Blob(['a'])
  const done: HeicAnswer = { status: 'done', blob: new Blob(['jpeg']) }
  const started = (count: number) => vi.waitFor(() => expect(workers.flatMap(({ requests }) => requests)).toHaveLength(count))
  beforeEach(() => vi.useFakeTimers())
  afterEach(async () => {
    await vi.advanceTimersByTimeAsync(60_000)
    vi.useRealTimers()
    workers.length = 0
  })

  it('is shared, takes one photo at a time, and puts an opened photo first', async () => {
    const thumbnails = [heicToJpeg({ file, maxSide: 1 }), heicToJpeg({ file, maxSide: 2 })]
    const opened = heicToJpeg({ file })
    for (const count of [1, 2, 3]) {
      await started(count)
      workers[0]!.answer(done)
    }
    await Promise.all([...thumbnails, opened])
    expect(workers).toHaveLength(1)
    expect(workers[0]!.requests.map(({ maxSide }) => maxSide)).toEqual([1, undefined, 2])
    await vi.advanceTimersByTimeAsync(20_000)
    expect(workers[0]!.terminate).toHaveBeenCalled()
  })

  it('is stopped when a photo takes too long, and the next one gets a new worker', async () => {
    const slow = expect(heicToJpeg({ file })).rejects.toMatchObject({ problem: 'slow' })
    await started(1)
    await vi.advanceTimersByTimeAsync(60_000)
    await slow
    expect(workers[0]!.terminate).toHaveBeenCalled()
    const next = heicToJpeg({ file })
    await started(2)
    workers[1]!.answer(done)
    expect(await (await next).text()).toBe('jpeg')
  })

  it('refuses a file that is too large without starting', async () => {
    const large = { size: HEIC_LIMIT + 1 } as Blob
    await expect(heicToJpeg({ file: large })).rejects.toMatchObject({ problem: 'large' })
    expect(workers).toHaveLength(0)
  })
})
