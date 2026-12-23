// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { readText } from '../preview'

async function save(original: string, edited: string): Promise<string> {
  const content = await readText(new File([original], 'input.txt'))
  const file = content.encode(edited, 'output.txt')
  // Inspect bytes without stripping an existing UTF-8 byte order mark.
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await file.arrayBuffer())
}

describe('text preview line endings', () => {
  it.each(['\n', '\r\n', '\r'])('keeps a uniform %j ending on edited and new lines', async (ending) => {
    const original = ['first', 'second', ''].join(ending)
    const expected = ['first', 'changed', 'added', ''].join(ending)
    expect(await save(original, 'first\nchanged\nadded\n')).toBe(expected)
  })

  it('keeps mixed endings when changing one character on the last line', async () => {
    expect(await save('a\r\nb\nc\rd', 'a\nb\nc\nd!')).toBe('a\r\nb\nc\rd!')
  })

  it('keeps anchored endings through an insertion or deletion', async () => {
    const original = 'head\r\nreplace\nkeep\rtrail\n'
    expect(await save(original, 'head\nedited\ninserted\nkeep\ntrail\n')).toBe(
      'head\r\nedited\ninserted\nkeep\rtrail\n',
    )
    expect(await save(original, 'head\nkeep\ntrail\n')).toBe('head\r\nkeep\rtrail\n')
  })

  it('keeps unchanged middle lines between in-place edits', async () => {
    expect(await save('a\r\nb\nc\rd\r\nend', 'A\nb\nc\nD\nend')).toBe('A\r\nb\nc\rD\r\nend')
  })

  it('uses the first original ending when counts tie', async () => {
    expect(await save('x\ry\r\nz', 'X\nY\nZ')).toBe('X\rY\rZ')
  })

  it('does not merge two breaks when an edit leaves an empty line', async () => {
    expect(await save('a\rb\nc\nend', 'a\n\nc\nend')).toBe('a\r\r\nc\nend')
  })

  it('preserves the mark and final blank lines on an unchanged save', async () => {
    const original = '\ufeffα\r\n\rβ\n'
    expect(await save(original, 'α\n\nβ\n')).toBe(original)
  })

  it('uses LF for a new break in a file without any original break', async () => {
    expect(await save('first', 'first\nsecond')).toBe('first\nsecond')
  })
})
