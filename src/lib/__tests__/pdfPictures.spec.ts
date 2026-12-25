// @vitest-environment node
import { expect, it } from 'vitest'
import { numbered } from '../pdfPictures'

it('numbers pictures so that they sort in the right order', () => {
  expect(numbered(1, 1)).toBe('01')
  const names = Array.from({ length: 120 }, (_, index) => numbered(index + 1, 120))
  expect(names[8]).toBe('009')
  expect(names.toSorted()).toEqual(names)
})
