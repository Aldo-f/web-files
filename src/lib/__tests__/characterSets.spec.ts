// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { asUtf8, canBecomeUtf8, CHARACTER_SETS, looksLikeText, readText, showBytes } from '../preview'

const bytes = (...values: number[]) => new Uint8Array(values)
const encoder = new TextEncoder()

describe('looksLikeText', () => {
  it.each([
    ['plain text', encoder.encode('BEGIN:VCARD\r\nN:Doe\t1\r\n')],
    ['an empty file', bytes()],
    ['UTF-8 with accents', encoder.encode('café Ω я')],
    ['UTF-8 that is cut in a character', encoder.encode('aaé').subarray(0, 3)],
    ['windows-1251', bytes(0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2)],
    ['UTF-16', new Uint8Array(Buffer.from('hello there', 'utf16le'))],
  ])('says yes to %s', (_, head) => expect(looksLikeText(head)).toBe(true))

  it.each([
    ['a program', bytes(0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0)],
    ['a PNG', bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)],
    ['a small GZ without zeros', bytes(0x1f, 0x8b, 0x41, 0x42)],
  ])('says no to %s', (_, head) => expect(looksLikeText(head)).toBe(false))
})

describe('an older text file', () => {
  const polish = new File([bytes(0x5a, 0x61, 0xbf, 0xf3, 0xb3, 0xe6)], 'a.txt')
  const russian = new File([bytes(0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2)], 'a.txt')

  it('is readable with the right character set', async () => {
    expect((await readText(polish, 'windows-1250')).text).toBe('Zażółć'.slice(0, 4) + 'łć')
    const content = await readText(russian, 'windows-1251')
    expect(content).toMatchObject({ text: 'Привет', encoding: 'windows-1251', viewOnly: 'encoding', isUtf8: false })
  })

  it('has the same text after it is saved as UTF-8', async () => {
    const content = asUtf8(await readText(russian, 'windows-1251'))
    expect(content.viewOnly).toBeNull()
    const again = await readText(content.encode(content.text, 'a.txt'))
    expect(again).toMatchObject({ text: 'Привет', encoding: 'utf-8', viewOnly: null, isUtf8: true })
  })

  it('can’t be changed to UTF-8 when that would lose characters', async () => {
    expect(canBecomeUtf8(await readText(russian, 'windows-1251'))).toBe(true)
    expect(canBecomeUtf8(await readText(russian, 'utf-8'))).toBe(false)
    expect(canBecomeUtf8(await readText(new File([bytes(0x61, 0, 0xe9)], 'a')))).toBe(false)
    const wide = new File([new Uint8Array(Buffer.from('hello there', 'utf16le'))], 'a.txt')
    expect(canBecomeUtf8(await readText(wide))).toBe(true)
    expect(canBecomeUtf8(await readText(wide, 'windows-1252'))).toBe(false)
  })
})

it('offers only character sets that browsers know by that name', () => {
  for (const [encoding] of CHARACTER_SETS) expect(new TextDecoder(encoding).encoding).toBe(encoding)
})

it('shows bytes with their place and characters', () => {
  const lines = showBytes(encoder.encode('MZ\0é1234')).split('\n')
  expect(lines).toEqual(['000000  4d 5a 00 c3 a9 31 32 33  MZ...123', `000008  34${' '.repeat(23)}4`])
})
