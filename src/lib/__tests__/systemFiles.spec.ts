import { describe, expect, it } from 'vitest'
import { filesIn } from '../edits'
import { fileEntry, MemoryFolder } from '../folders'
import { withoutSystemFiles } from '../systemFiles'

async function keptOf(...paths: string[]) {
  const root = new MemoryFolder('')
  for (const path of paths) {
    const folders = path.split('/')
    const name = folders.pop()!
    root.add(folders, fileEntry(new File(['x'], name)))
  }
  const { items, leftOut } = await withoutSystemFiles(await root.list())
  const kept = (await filesIn(items)).map(({ file, path }) => [...path, file.name].join('/'))
  return { kept: kept.sort(), leftOut: leftOut.sort() }
}

describe('withoutSystemFiles', () => {
  it('keeps only the photos of a zip from a Mac', async () => {
    const photos = [1, 2, 3, 4, 5].map((number) => `Homework/IMG_${number}.jpg`)
    const hidden = photos.map((path) => `__MACOSX/${path.replace('/', '/._')}`)
    const others = ['Homework/.DS_Store', '__MACOSX/._Homework', '__MACOSX/Homework/._.DS_Store']
    expect(await keptOf(...photos, ...hidden, ...others)).toEqual({ kept: photos, leftOut: [...hidden, ...others].sort() })
  })

  it('knows the files of Windows, also in other letters', async () => {
    const { kept } = await keptOf('a.jpg', 'Thumbs.db', 'thumbs.db', 'sub/Desktop.ini', 'sub/b.jpg')
    expect(kept).toEqual(['a.jpg', 'sub/b.jpg'])
  })

  it('keeps a name that starts with ._ when nothing belongs to it', async () => {
    const { kept, leftOut } = await keptOf('._notes.txt', 'sub/a.txt', 'sub/._a.txt')
    expect(kept).toEqual(['._notes.txt', 'sub/a.txt'])
    expect(leftOut).toEqual(['sub/._a.txt'])
  })

  it('leaves nothing out when there is nothing else', async () => {
    expect(await keptOf('Thumbs.db', 'sub/.DS_Store')).toEqual({ kept: ['Thumbs.db', 'sub/.DS_Store'], leftOut: [] })
  })
})
