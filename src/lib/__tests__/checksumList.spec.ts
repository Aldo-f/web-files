import { expect, it } from 'vitest'
import { formatChecksumList, isChecksumList, parseChecksumList, readChecksumList } from '../checksumList'

const [MD5, SHA] = ['a'.repeat(32), 'b'.repeat(64)]
const pathsIn = (text: string) => parseChecksumList(text, 'x.sha256')?.map(({ path }) => path)

it('reads lists of Linux, 7-Zip, macOS and Windows', () => {
  expect(parseChecksumList(`${SHA}  dir/a b.txt\n${SHA.toUpperCase()} *./c.txt\n`, 'x')).toEqual([
    { path: 'dir/a b.txt', algorithm: 'SHA-256', value: SHA },
    { path: 'c.txt', algorithm: 'SHA-256', value: SHA },
  ])
  expect(pathsIn(`; a comment\r\n${SHA} *dir\\sub\\a.txt\r\n`)).toEqual(['dir/sub/a.txt'])
  expect(pathsIn(`SHA256 (dir/a (1).txt) = ${SHA}`)).toEqual(['dir/a (1).txt'])
  expect(pathsIn(SHA)).toEqual(['x'])
  expect(pathsIn('no list\n12345  a.txt')).toBeUndefined()
})

it('uses the strongest checksum of a file', () => {
  expect(parseChecksumList(`${SHA}  a\n${MD5}  a`, 'x')).toMatchObject([{ algorithm: 'SHA-256' }])
})

it('reads back what it writes, also names with special letters', () => {
  const list = ['a.txt', 'dir/é.txt', 'back\\slash', 'new\nline'].map((path) => ({ path, algorithm: 'SHA-256' as const, value: SHA }))
  expect(parseChecksumList(formatChecksumList(list), 'x')).toEqual(list)
  expect(formatChecksumList(list.slice(0, 1))).toBe(`${SHA} *a.txt\n`)
})

it('reads the letters of PowerShell and of older programs', async () => {
  const text = `${MD5}  é.txt`
  const wide = new Uint8Array([0xff, 0xfe, ...[...text].flatMap((letter) => [letter.charCodeAt(0), 0])])
  const old = Uint8Array.from(text, (letter) => letter.charCodeAt(0))
  for (const bytes of [wide, old]) expect(await readChecksumList(new File([bytes], 'x.md5'))).toMatchObject([{ path: 'é.txt' }])
})

it('knows a list by its name', () => {
  expect(['SHA256SUMS', 'sha256sum.txt', 'a.zip.sha256', 'x.MD5'].every(isChecksumList)).toBe(true)
  expect(['notes.txt', 'sha256', 'a.sha256.txt'].some(isChecksumList)).toBe(false)
})
