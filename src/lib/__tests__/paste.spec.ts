import { expect, it } from 'vitest'
import { takePasted } from '../drop'
import { fileEntry, MemoryFolder } from '../folders'
import { undoCreateFile } from '../undo'

const clipboard = (text: string, ...files: File[]) => ({ files, items: [], getData: () => text }) as unknown as DataTransfer
const picture = (lastModified = Date.now(), name = 'image.png') => new File(['png'], name, { type: 'image/png', lastModified })

it('takes a screenshot as a picture', () => {
  const file = picture()
  expect(takePasted(clipboard('', file))).toEqual({ kind: 'picture', file })
})

it('takes the text of cells that also come as a picture', () => {
  expect(takePasted(clipboard('1\t2', picture()))).toEqual({ kind: 'text', text: '1\t2' })
})

it.each([
  ['a picture file', [picture(Date.now(), 'cat.png')]],
  ['an older file with the name of a screenshot', [picture(1000)]],
  ['more files', [picture(), new File(['b'], 'b.txt')]],
])('keeps the names of %s', async (_, files) => {
  const pasted = takePasted(clipboard('', ...files))
  expect(pasted?.kind).toBe('files')
  const { entries } = await (pasted as { read(): Promise<{ entries: { name: string }[] }> }).read()
  expect(entries.map(({ name }) => name)).toEqual(files.map(({ name }) => name))
})

it('has nothing to add for an empty clipboard', () => {
  expect(takePasted(clipboard(' \n'))).toBeNull()
})

it('takes back a new file, unless it was changed since', async () => {
  const folder = new MemoryFolder('root')
  const made = new File(['one'], 'a.txt')
  await folder.put('a.txt', fileEntry(made))
  await folder.put('b.txt', fileEntry(new File(['two'], 'b.txt')))
  const at = { level: { folder }, names: [] }
  const changed = undoCreateFile(at, () => 'b.txt', made)
  expect(await changed.run({})).toHaveLength(1)
  expect(changed.left()).toBe(1)
  const same = undoCreateFile(at, () => 'a.txt', made)
  expect(await same.run({})).toEqual([])
  expect(same.left()).toBe(0)
  expect(await folder.names()).toEqual(['b.txt'])
})
