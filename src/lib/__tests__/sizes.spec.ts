import { expect, it } from 'vitest'
import { type Entry, fileEntry, MemoryFolder } from '../folders'
import { typeName } from '../names'
import { addSizes } from '../sizes'

const file = (size: number | null): Entry => ({ ...fileEntry(new File([], 'a.txt')), size })
const folder = (name: string): Entry => ({ kind: 'directory', name, open: async () => new MemoryFolder(name) })

it('never leaves something out without saying so', () => {
  expect(addSizes([file(3), file(4)], new Map())).toEqual({ size: 7, isComplete: true, uncounted: 0 })
  expect(addSizes([file(3), file(null)], new Map())).toEqual({ size: 3, isComplete: false, uncounted: 0 })
  const counted = new Map([
    ['whole', { size: 10, isComplete: true }],
    ['part', { size: 5, isComplete: false }],
  ])
  const folders = [folder('whole'), folder('part'), folder('new')]
  expect(addSizes([file(3), ...folders], counted)).toEqual({ size: 13, isComplete: true, uncounted: 2 })
})

it('names a type only for a real ending', () => {
  expect(['a.pdf', 'b.JPEG', 'c.torrent', 'd.mp3'].map(typeName)).toEqual(['PDF', 'JPEG', 'TORRENT', 'MP3'])
  expect(['README', 'budget.2024', 'a.verylongending'].map(typeName)).toEqual(['', '', ''])
})
