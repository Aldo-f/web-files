import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FileEntry } from '@/lib/folders'
import FileThumbnail from '../FileThumbnail.vue'

// Every tile is on the screen.
beforeEach(() => {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close() {} }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private readonly onChange: (entries: { isIntersecting: boolean }[]) => void) {}
      observe() {
        this.onChange([{ isIntersecting: true }])
      }
      disconnect() {}
    },
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it.each([
  { locked: true, reads: 0 },
  { locked: false, reads: 1 },
])('reads a picture $reads times when locked is $locked', async ({ locked, reads }) => {
  const read = vi.fn(async () => new File([], 'a.png'))
  const entry = { kind: 'file', name: 'a.png', size: 1, modified: null, read } as unknown as FileEntry
  mount(FileThumbnail, { props: { entry, locked } })
  await flushPromises()
  expect(read).toHaveBeenCalledTimes(reads)
})
