import { describe, expect, it } from 'vitest'
import { partInName, readArchiveStart } from '../archiveType'

describe('a part of a split archive', () => {
  it.each([
    ['movie.part1.rar', 1],
    ['movie.PART03.rar', 3],
    ['movie.r00', 2],
    ['x.z01', 1],
    ['x.7z.001', 1],
    ['x.zip.002', 2],
    ['x.tar.gz.010', 10],
  ])('is known by the name %s', (name, number) => {
    expect(partInName(name)).toEqual({ number })
  })

  it.each(['a.rar', 'a.zip', 'part1.zip', 'version.7z', 'a.001', 'photo.001.jpg'])('is not %s', (name) => {
    expect(partInName(name)).toBeNull()
  })

  /** A rar of version 5 or 4, up to its flags. */
  const rar5 = (flags: number) => [0x52, 0x61, 0x72, 0x21, 0x1a, 7, 1, 0, 1, 2, 3, 4, 3, 1, 0, flags]
  const rar4 = (flags: number) => [0x52, 0x61, 0x72, 0x21, 0x1a, 7, 0, 1, 2, 0x73, flags, 0]
  const partOf = async (name: string, bytes: number[]) =>
    (await readArchiveStart(new File([Uint8Array.from(bytes)], name), name)).part

  it.each([rar4, rar5])('is known by the contents of a rar', async (rar) => {
    expect(await partOf('movie.rar', rar(1))).toEqual({ number: null })
    expect(await partOf('movie.part2.rar', rar(1))).toEqual({ number: 2 })
    expect(await partOf('movie.rar', rar(0))).toBeNull()
    // A whole rar that someone gave this name.
    expect(await partOf('report.part1.rar', rar(0))).toBeNull()
  })
})
