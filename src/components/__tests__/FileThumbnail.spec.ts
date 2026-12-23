import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, expect, it, vi } from 'vitest'
import { fileEntry } from '@/lib/folders'
import FileThumbnail from '../FileThumbnail.vue'

/** Tells each tile whether it is near the screen, in the order in which they are mounted. */
let tiles: { move(isIntersecting: boolean): void; isWatched: boolean }[] = []
let drawn: string[] = []
let finish: (() => void)[] = []

beforeEach(() => {
  tiles = []
  drawn = []
  finish = []
  vi.stubGlobal('IntersectionObserver', class {
    tile
    constructor(report: (changes: { isIntersecting: boolean }[]) => void) {
      this.tile = { isWatched: false, move: (isIntersecting: boolean) => report([{ isIntersecting }]) }
      tiles.push(this.tile)
    }
    observe() {
      this.tile.isWatched = true
    }
    disconnect() {
      this.tile.isWatched = false
    }
  })
  vi.stubGlobal('createImageBitmap', async (file: File) => {
    drawn.push(await file.text())
    await new Promise<void>((resolve) => finish.push(resolve))
    throw new Error('No picture in this test')
  })
})

const makeTiles = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    mount(FileThumbnail, { props: { entry: fileEntry(new File([String(index)], `${index}.png`)) } }),
  )

async function finishAll() {
  for (let isBusy = true; isBusy; ) {
    await vi.waitFor(async () => flushPromises())
    await new Promise((resolve) => setTimeout(resolve, 10))
    isBusy = finish.length > 0
    for (const done of finish.splice(0)) done()
  }
}

it('draws the newest first, and skips photos that went out of view', async () => {
  makeTiles(8)
  tiles.forEach((tile) => tile.move(true))
  // The first three have started. The next ones go out of view before their turn.
  tiles[3]!.move(false)
  tiles[4]!.move(false)
  await finishAll()
  expect(drawn.slice(0, 3).sort()).toEqual(['0', '1', '2'])
  expect(drawn.slice(3).sort()).toEqual(['5', '6', '7'])
  expect(tiles.map(({ isWatched }) => isWatched)).toEqual([false, false, false, true, true, false, false, false])

  tiles[3]!.move(true)
  await finishAll()
  expect(drawn.at(-1)).toBe('3')
  expect(drawn).toHaveLength(7)
})

it('starts with the photo that came into view last', async () => {
  makeTiles(6)
  tiles.forEach((tile) => tile.move(true))
  await vi.waitFor(() => expect(finish).toHaveLength(3))
  finish.shift()!()
  await vi.waitFor(() => expect(drawn).toHaveLength(4))
  expect(drawn[3]).toBe('5')
  await finishAll()
})

it('does not draw a photo that is gone', async () => {
  const photos = makeTiles(5)
  tiles.forEach((tile) => tile.move(true))
  photos[4]!.unmount()
  await finishAll()
  expect(drawn).toHaveLength(4)
})

it.each([
  { locked: true, times: 0 },
  { locked: false, times: 1 },
])('draws a photo $times times when locked is $locked', async ({ locked, times }) => {
  mount(FileThumbnail, { props: { entry: fileEntry(new File(['a'], 'a.png')), locked } })
  for (const tile of tiles) if (tile.isWatched) tile.move(true)
  await finishAll()
  expect(drawn).toHaveLength(times)
})
