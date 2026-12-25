// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { deletable, findDuplicates, type Duplicates } from '../duplicates'
import { DiskFolder, fileEntry, MemoryFolder } from '../folders'
import { TRASH } from '../trash'

const file = (name: string, contents: string, day = 1) => fileEntry(new File([contents], name, { lastModified: Date.UTC(2026, 0, day) }))
const pathsOf = ({ groups }: Duplicates) => groups.map(({ copies }) => copies.map(({ path }) => path))

async function folderWithCopies() {
  const root = new MemoryFolder('root')
  await root.put('form (1).pdf', file('form (1).pdf', 'form', 5))
  await root.put('form.pdf', file('form.pdf', 'form', 2))
  await root.put('same size.txt', file('same size.txt', 'farm'))
  for (const name of ['empty', 'empty too']) await root.put(name, file(name, ''))
  const sub = await root.createFolder('sub')
  await sub.put('other name.pdf', file('other name.pdf', 'form', 1))
  return { root, sub }
}

it('finds equal files with other names and in subfolders, the oldest first', async () => {
  const { root } = await folderWithCopies()
  expect(pathsOf(await findDuplicates(root))).toEqual([['sub/other name.pdf', 'form.pdf', 'form (1).pdf']])
})

it('puts the group that wastes the most space first', async () => {
  const { root } = await folderWithCopies()
  for (const name of ['big', 'big 2']) await root.put(name, file(name, 'x'.repeat(100)))
  expect(pathsOf(await findDuplicates(root))[0]).toEqual(['big', 'big 2'])
})

it('leaves out deleted files, and counts what can’t be read', async () => {
  const { root, sub } = await folderWithCopies()
  await (await root.createFolder(TRASH)).put('form.pdf', file('form.pdf', 'form'))
  sub.list = async () => Promise.reject(new DOMException('No', 'NotReadableError'))
  const found = await findDuplicates(root)
  expect(pathsOf(found)).toEqual([['form.pdf', 'form (1).pdf']])
  expect(found.skipped).toBe(1)
})

it('reads only the start of large files that begin differently', async () => {
  const [start, end] = ['a'.repeat(70_000), 'b'.repeat(70_000)]
  const files = [file('1', `${start}x`), file('2', `${start}y`), file('3', `${start}x`), file('4', `${end}x`)]
  const reads = files.map((entry) => vi.spyOn(entry, 'writeTo'))
  // Only on a disk is reading a part faster.
  const disk = Object.create(DiskFolder.prototype) as DiskFolder
  disk.list = async () => files
  expect(pathsOf(await findDuplicates(disk))).toEqual([['1', '3']])
  expect(reads.map((read) => read.mock.calls.length)).toEqual([1, 1, 1, 0])
})

it('tells how far it is, and stops', async () => {
  const { root } = await folderWithCopies()
  const onProgress = vi.fn()
  await findDuplicates(root, { onProgress })
  expect(onProgress).toHaveBeenLastCalledWith({ files: 3, total: 4, name: expect.any(String) })
  const controller = new AbortController()
  const stopping = findDuplicates(root, { signal: controller.signal, onProgress: ({ total }) => total && controller.abort() })
  await expect(stopping).rejects.toMatchObject({ name: 'AbortError' })
})

it('always leaves one file of a group', async () => {
  const { groups } = await findDuplicates((await folderWithCopies()).root)
  const [all] = groups.map(({ copies }) => copies)
  expect(deletable(groups, new Set(all)).length).toBe(2)
  expect(deletable(groups, new Set([all![0]!]))).toEqual([all![0]])
})
