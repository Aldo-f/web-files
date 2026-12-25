// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { DiskFolder, loadDetails, type FileEntry } from '../folders'
import { searchFiles } from '../search'
import { FakeDisk } from './fakeDisk'

async function diskWithFiles() {
  const disk = new FakeDisk()
  const { root } = disk
  for (const name of ['a.txt', 'b.txt']) disk.write(name, '12345')
  await root.getDirectoryHandle('sub', { create: true })
  const getFile = vi.spyOn(Object.getPrototypeOf(await root.getFileHandle('a.txt')), 'getFile')
  return { root, getFile }
}

it('lists names without reading any file, and reads each one only once', async () => {
  const { root, getFile } = await diskWithFiles()
  const entries = await new DiskFolder(root).list({ onlyNames: true })
  expect(entries.map(({ name }) => name).toSorted()).toEqual(['a.txt', 'b.txt', 'sub'])
  expect(getFile).not.toHaveBeenCalled()
  const file = entries.find(({ name }) => name === 'a.txt') as FileEntry
  expect(file).toMatchObject({ size: null, modified: null })
  await Promise.all([file.load?.(), loadDetails(entries)])
  expect(file).toMatchObject({ size: 5, modified: expect.any(Date) })
  expect(file.load).toBeUndefined()
  expect(getFile).toHaveBeenCalledTimes(2)
  getFile.mockRestore()
})

it('searches names without reading files', async () => {
  const { root, getFile } = await diskWithFiles()
  const found: string[] = []
  const levels = [{ folder: new DiskFolder(root) }]
  for await (const { entry } of searchFiles(levels, 'a', new AbortController().signal, { below: true })) found.push(entry.name)
  expect(found).toEqual(['a.txt'])
  expect(getFile).not.toHaveBeenCalled()
  getFile.mockRestore()
})
