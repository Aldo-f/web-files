import { expect, it } from 'vitest'
import { mayContain } from '../searchBytes'

const PART = 4 * 1024 * 1024

it.each([0, PART - 3, PART, 2 * PART - 9, 2 * PART + 5])('finds a word at %i', async (at) => {
  const bytes = new Uint8Array(2 * PART + 40)
  bytes.set(new TextEncoder().encode('/Encrypt'), at)
  expect(await mayContain(new Blob([bytes]), '/Encrypt')).toBe(true)
  expect(await mayContain(new Blob([bytes]), '/Encrypted')).toBe(false)
})
