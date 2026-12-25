import { describe, expect, it } from 'vitest'
import { endingChange } from '../names'

describe('endingChange', () => {
  it.each([
    ['answers.txt', 'answers', '', 'answers.txt'],
    ['answers.txt', 'answers.', '', 'answers.txt'],
    ['answers.txt', 'answers.pdf', '.pdf', 'answers.txt'],
    ['a.tar.gz', 'b.gz', '.gz', 'b.tar.gz'],
    ['a.pdf', 'version 1.5', '', 'version 1.5.pdf'],
    ['a.pdf', 'Mr. Smith', '', 'Mr. Smith.pdf'],
    ['a.jpg', 'a.png', '.png', 'a.jpg'],
  ])('%s to %s', (before, after, to, kept) => {
    expect(endingChange(before, after)).toMatchObject({ to, kept })
  })

  it.each([
    ['answers.txt', 'other.txt'],
    ['answers.txt', 'ANSWERS.TXT'],
    ['a.jpg', 'a.JPEG'],
    ['a.jpeg', 'a.jpg'],
    ['README', 'README.md'],
    ['a.txt', ''],
    ['a.txt', '.txt'],
  ])('%s to %s keeps the type', (before, after) => {
    expect(endingChange(before, after)).toBeNull()
  })
})
