// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DiskFolder, fileEntry, MemoryFolder, type Entry, type FolderEntry } from '../folders'
import { JobProgress, type JobState } from '../jobProgress'
import { progressText, timeLeft } from '../progressText'
import { copyEntries, moveEntries } from '../operations'
import { Counter, FileMeter, type Total } from '../totals'
import { zipFile } from '../zip'
import { FakeDisk } from './fakeDisk'

const MB = 1024 * 1024

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

function follow() {
  const states: JobState[] = []
  return { states, progress: new JobProgress((state) => states.push(state)), last: () => states.at(-1)! }
}

it('has no percentage until the total is known, and never goes back', () => {
  const { states, progress, last } = follow()
  progress.report({ name: 'a.txt', files: 0 })
  expect(last().part).toBeNull()
  progress.setTotal({ files: 4, bytes: 4 * MB })
  progress.addBytes(MB)
  vi.advanceTimersByTime(100)
  const before = last().part!
  expect(before).toBeGreaterThan(0.1)
  progress.report({ name: 'a.txt', files: 0 })
  progress.setTotal({ files: 40, bytes: 40 * MB })
  vi.advanceTimersByTime(100)
  expect(last().part).toBe(before)
  progress.finish(true)
  expect(last()).toMatchObject({ part: 1, files: 40, bytes: 40 * MB })
  expect(states.length).toBeLessThan(6)
})

it('stays busy for one item without a size', () => {
  const { progress, last } = follow()
  progress.setTotal({ files: 1, bytes: null })
  expect(last().part).toBeNull()
})

it('tells the time after 5 seconds, and at most every 5 seconds', () => {
  const { states, progress } = follow()
  progress.setTotal({ files: 1, bytes: 100 * MB })
  for (let second = 0; second < 14; second++) {
    vi.advanceTimersByTime(1000)
    progress.addBytes(MB)
  }
  const times = states.map(({ left }) => left)
  expect(times.slice(0, 5)).toEqual([null, null, null, null, null])
  expect(new Set(times).size).toBe(3)
  expect(times.at(-1)! / 1000).toBeCloseTo(90, -1)
})

it('puts the progress in words', () => {
  const state = { name: '', files: 23, bytes: 1.2 * 1024 * MB, part: 0.5, left: null }
  expect(progressText({ ...state, total: null })).toBe('23 done')
  expect(progressText({ ...state, total: { files: 400, bytes: null } })).toBe('23 of 400')
  expect(progressText({ ...state, total: { files: 400, bytes: 3.4 * 1024 * MB } })).toMatch(/^23 of 400, 1\.2 .+ of 3\.4 /)
  expect([20_000, 60_000, 130_000, 7_300_000].map(timeLeft)).toEqual(['Less than a minute left', 'About 1 minute left', 'About 2 minutes left', 'About 2 hours left'])
})

it('counts what moved away while it was counting', async () => {
  const file = fileEntry(new File(['12345'], 'a.txt'))
  const counter = new Counter()
  let answer!: (inside: Entry[]) => void
  const folder = { list: () => new Promise<Entry[]>((resolve) => (answer = resolve)) } as unknown as MemoryFolder
  const entry: FolderEntry = { kind: 'directory', name: 'sub', open: async () => folder }
  const counting = counter.count([entry])
  await vi.advanceTimersByTimeAsync(0)
  counter.know(entry, [file, file])
  answer([])
  expect(await counting).toEqual({ files: 2, bytes: 10 })
})

it('counts a file once when it is written again', () => {
  const counts: number[] = []
  const meter = new FileMeter(10, (count) => counts.push(count))
  meter.add(6)
  meter.restart()
  meter.add(4)
  meter.add(5)
  meter.finish()
  meter.finish()
  expect(counts).toEqual([6, 3, 1])
})

it.each(['copy', 'move'] as const)('tells every byte of a %s to a disk', async (action) => {
  vi.useRealTimers()
  const source = new MemoryFolder('source')
  source.add([], fileEntry(new File([new Uint8Array(3 * MB)], 'large.bin')))
  source.add(['sub', 'deep'], fileEntry(new File(['abc'], 'small.txt')))
  const target = new DiskFolder(new FakeDisk().root)
  let total: Total | null = null
  let bytes = 0
  let calls = 0
  const options = {
    onTotal: (found: Total) => (total = found),
    onBytes: (count: number) => {
      bytes += count
      calls++
    },
  }
  const failures = action === 'copy' ? await copyEntries(await source.list(), target, options) : await moveEntries(await source.list(), source, target, options)
  expect(failures).toEqual([])
  expect(total).toEqual({ files: 2, bytes: 3 * MB + 3 })
  expect(bytes).toBe(3 * MB + 3)
  expect(calls).toBeGreaterThan(1)
  expect((await target.fileNamed('large.bin'))?.size).toBe(3 * MB)
})

it('tells about every file in a zip, also when a small one was just done', async () => {
  vi.useRealTimers()
  const seen: string[] = []
  const files = ['a.txt', 'b.txt', 'c.txt', 'large.bin'].map((name) => fileEntry(new File(['x'], name)))
  await zipFile('box.zip', files, { onProgress: ({ name, files }) => seen.push(`${files} ${name}`) }).read()
  expect(seen).toEqual(['0 a.txt', '1 b.txt', '2 c.txt', '3 large.bin'])
})

it('shows the last of many quick reports, but not each one', () => {
  const { states, progress, last } = follow()
  for (let files = 0; files < 1000; files++) progress.report({ name: `${files}.txt`, files })
  vi.advanceTimersByTime(100)
  expect(states).toHaveLength(2)
  expect(last()).toMatchObject({ name: '999.txt', files: 999 })
})
