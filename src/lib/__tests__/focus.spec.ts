import { describe, expect, it } from 'vitest'
import { successor } from '../focus'

describe('successor', () => {
  const before = ['a', 'b', 'c', 'd']

  it('is the next name after a delete', () => {
    expect(successor(before, ['a', 'c', 'd'], 'b')).toBe('c')
  })
  it('skips names that are gone too', () => {
    expect(successor(before, ['a', 'd'], 'b')).toBe('d')
  })
  it('is the last name when the end is deleted', () => {
    expect(successor(before, ['a', 'b'], 'd')).toBe('b')
  })
  it('is the new name after a rename, wherever it is now', () => {
    expect(successor(before, ['z', 'a', 'c', 'd'], 'b')).toBe('z')
  })
  it('is nothing in an empty or another folder', () => {
    expect(successor(before, [], 'b')).toBeUndefined()
    expect(successor([], ['x'], 'b')).toBeUndefined()
  })
})
