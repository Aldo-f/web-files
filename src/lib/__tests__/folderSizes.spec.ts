// @vitest-environment node
import { expect, it } from 'vitest'
import { fileEntry, MemoryFolder } from '../folders'
import { MAX_LARGEST, measureFolder } from '../folderSizes'
import { TRASH } from '../trash'

const put = (folder: MemoryFolder, name: string, size: number) => folder.put(name, fileEntry(new File(['x'.repeat(size)], name)))

async function tree() {
  const root = new MemoryFolder('root')
  await put(root, 'top', 1)
  const a = await root.createFolder('a')
  await put(a, 'one', 10)
  const deep = await a.createFolder('deep')
  await put(deep, 'two', 100)
  const b = await root.createFolder('b')
  await put(b, 'three', 5)
  return { root, a, deep, b }
}

it('counts everything below each folder', async () => {
  const { root } = await tree()
  const { files, size, sizes, skipped } = await measureFolder([{ folder: root }])
  expect({ files, size, skipped }).toEqual({ files: 4, size: 116, skipped: 0 })
  expect(Object.fromEntries(sizes)).toEqual({
    a: { size: 110, isComplete: true },
    'a/deep': { size: 100, isComplete: true },
    b: { size: 5, isComplete: true },
  })
})

it('counts deleted files, but doesn’t offer them as large files', async () => {
  const { root } = await tree()
  await put(await root.createFolder(TRASH), 'old', 500)
  const { sizes, largest } = await measureFolder([{ folder: root }])
  expect(sizes.get(TRASH)?.size).toBe(500)
  expect(largest.map(({ entry, levels }) => [entry.name, levels.at(-1)!.folder.name])).toEqual([
    ['two', 'deep'],
    ['one', 'a'],
    ['three', 'b'],
    ['top', 'root'],
  ])
})

it('keeps only the largest files, in order', async () => {
  const root = new MemoryFolder('root')
  const sizes = Array.from({ length: MAX_LARGEST + 10 }, (_, index) => ((index * 7) % (MAX_LARGEST + 10)) + 1)
  for (const [index, size] of sizes.entries()) await put(root, `${index}`, size)
  const { largest } = await measureFolder([{ folder: root }])
  expect(largest.map(({ size }) => size)).toEqual(sizes.toSorted((a, b) => b - a).slice(0, MAX_LARGEST))
})

it('marks a folder with something unreadable as incomplete', async () => {
  const { root, deep } = await tree()
  deep.list = () => Promise.reject(new DOMException('No', 'NotReadableError'))
  const { sizes, skipped } = await measureFolder([{ folder: root }])
  expect(skipped).toBe(1)
  expect(sizes.get('a')).toEqual({ size: 10, isComplete: false })
  expect(sizes.get('b')).toEqual({ size: 5, isComplete: true })
})

it('keeps what is known when it is stopped, also when a folder never answers', async () => {
  const { root, deep } = await tree()
  const controller = new AbortController()
  deep.list = () => new Promise(() => setTimeout(() => controller.abort()))
  const { sizes, skipped } = await measureFolder([{ folder: root }], { signal: controller.signal })
  expect(sizes.get('a')).toEqual({ size: 10, isComplete: false })
  expect(sizes.has('b')).toBe(false)
  expect(skipped).toBe(0)
})
