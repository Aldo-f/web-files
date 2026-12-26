import { describe, expect, it } from 'vitest'
import { findMatches, matchFrom, replaceMatches } from '../textMatches'

describe('finding', () => {
  it('takes the text literally, and follows the choice for capitals', () => {
    expect(findMatches('a.b axb A.B', 'a.b', false)).toEqual([0, 8])
    expect(findMatches('a.b axb A.B', 'a.b', true)).toEqual([0])
    expect(findMatches('abc', '', true)).toEqual([])
  })

  it('stops at the maximum', () => {
    expect(findMatches('a'.repeat(50), 'a', true, 10)).toHaveLength(10)
  })

  it('goes on at the start after the last match', () => {
    expect(matchFrom('cat dog cat', 'cat', true, 0)).toBe(0)
    expect(matchFrom('cat dog cat', 'cat', true, 3)).toBe(8)
    expect(matchFrom('cat dog cat', 'cat', true, 11)).toBe(0)
    expect(matchFrom('cat', 'x', true, 0)).toBeNull()
    expect(matchFrom('cat', '', true, 0)).toBeNull()
  })
})

describe('replacing', () => {
  const replaced = (text: string, find: string, replacement: string, caret = 0) => {
    const change = replaceMatches(text, find, false, replacement, caret)
    if (!change) return null
    const result = text.slice(0, change.from) + change.insert + text.slice(change.to)
    return { result, before: result.slice(0, change.caret) }
  }

  it('replaces every match, and leaves the text around them alone', () => {
    expect(replaced('one two One.', 'one', '$&')!.result).toBe('$& two $&.')
    expect(replaced('one', 'x', 'y')).toBeNull()
    expect(replaced('one', '', 'y')).toBeNull()
  })

  it.each([
    ['before the first match', 1, 'a'],
    ['in a match', 3, 'a 1234'],
    ['right after a match', 5, 'a 1234'],
    ['between two matches', 7, 'a 1234 b'],
    ['behind the last match', 12, 'a 1234 b 1234 '],
  ])('keeps the cursor at its place %s', (_, caret, before) => {
    expect(replaced('a one b one c', 'one', '1234', caret)!.before).toBe(before)
  })
})
