import type { Locator, Page } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { expect, openFiles, test, testFile } from './fixtures'

test.use({ hasTouch: true })

/** A finger on the screen. Places are parts of the width and height of an element. */
interface Finger {
  move(x: number, y: number): Promise<void>
  lift(): Promise<void>
}

/** Real touches in Chromium. Firefox has no way to send them, so there the events are made here. */
async function touchScreen(page: Page, browserName: string) {
  const touches = new Map<number, { x: number; y: number }>()
  const isReal = browserName === 'chromium'
  const session = isReal ? await page.context().newCDPSession(page) : null
  if (!isReal) await page.evaluate(() => (Element.prototype.setPointerCapture = () => {}))
  let last = 0

  return async (target: Locator, x: number, y: number): Promise<Finger> => {
    const id = ++last
    const box = (await target.boundingBox())!
    const at = (right: number, down: number) => ({ x: box.x + box.width * right, y: box.y + box.height * down })
    const send = async (type: 'start' | 'move' | 'end') => {
      if (session) {
        // At the end only the lifted finger is named, and otherwise every finger on the screen.
        const named = [...touches].filter(([touch]) => type !== 'end' || touch === id)
        const touchPoints = named.map(([touch, place]) => ({ ...place, id: touch }))
        const names = { start: 'touchStart', move: 'touchMove', end: 'touchEnd' } as const
        await session.send('Input.dispatchTouchEvent', { type: names[type], touchPoints })
        return
      }
      const { x: clientX, y: clientY } = touches.get(id)!
      const name = { start: 'pointerdown', move: 'pointermove', end: 'pointerup' }[type]
      const options = { bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', button: 0, clientX, clientY }
      await target.evaluate((element, [event, init]) => element.dispatchEvent(new PointerEvent(event, init)), [name, options] as const)
    }
    touches.set(id, at(x, y))
    await send('start')
    return {
      move: async (right, down) => {
        touches.set(id, at(right, down))
        await send('move')
      },
      lift: async () => {
        await send('end')
        touches.delete(id)
      },
    }
  }
}

async function openEditor(page: Page) {
  const document = await PDFDocument.create()
  document.addPage([400, 400])
  await openFiles(page, testFile('one.pdf', await document.save()))
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await page.getByRole('button', { name: 'Page 1' }).click()
  await page.getByRole('button', { name: 'Add text or signature' }).click()
}

test.beforeEach(async ({ page }) => {
  await page.goto('./')
})

test('a resting hand does not change a signature', async ({ page, browserName }) => {
  await openEditor(page)
  await page.getByRole('button', { name: 'Add signature' }).click()
  const touch = await touchScreen(page, browserName)
  const pad = page.locator('.pad canvas')
  const drawing = () => pad.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())
  const draw = async (y: number) => {
    const finger = await touch(pad, 0.2, y)
    for (const x of [0.3, 0.5, 0.7]) await finger.move(x, y)
    return finger
  }
  await (await draw(0.3)).lift()
  await (await draw(0.6)).lift()
  const alone = await drawing()

  await page.getByRole('button', { name: 'Clear', exact: true }).click()
  const before = await touch(pad, 0.9, 0.9)
  await (await draw(0.3)).lift()
  await (await draw(0.6)).lift()
  await before.move(0.8, 0.8)
  await before.lift()
  expect(await drawing() === alone).toBe(true)

  await page.getByRole('button', { name: 'Clear', exact: true }).click()
  const first = await draw(0.3)
  const during = await touch(pad, 0.9, 0.9)
  await during.move(0.8, 0.8)
  await first.lift()
  await (await draw(0.6)).lift()
  await during.lift()
  expect(await drawing() === alone).toBe(true)
})

test('a tap leaves a dot in a signature', async ({ page, browserName }) => {
  await openEditor(page)
  await page.getByRole('button', { name: 'Add signature' }).click()
  const pad = page.locator('.pad canvas')
  /** The size of everything that is drawn, in pixels of the picture. */
  const inkOf = (target: Locator) =>
    target.evaluate(async (element: HTMLCanvasElement | HTMLImageElement) => {
      const image = await createImageBitmap(element)
      const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!
      context.drawImage(image, 0, 0)
      const { data } = context.getImageData(0, 0, image.width, image.height)
      const inked = Array.from({ length: data.length / 4 }, (_, index) => index).filter((index) => data[index * 4 + 3]! > 100)
      const sizeOf = (values: number[]) => (values.length ? Math.max(...values) - Math.min(...values) + 1 : 0)
      return { width: sizeOf(inked.map((index) => index % image.width)), height: sizeOf(inked.map((index) => Math.floor(index / image.width))) }
    })
  const place = page.getByRole('button', { name: 'Place on page' })
  await expect(place).toBeDisabled()
  const touch = await touchScreen(page, browserName)
  await (await touch(pad, 0.5, 0.5)).lift()
  const dot = await inkOf(pad)
  for (const side of [dot.width, dot.height]) expect(Math.abs(side - 7)).toBeLessThanOrEqual(1)
  await place.click()
  expect(await inkOf(page.locator('.stamp img'))).toEqual(dot)
})

test('a second finger does not move or resize text', async ({ page, browserName }) => {
  await openEditor(page)
  await page.getByRole('button', { name: 'Add text' }).click()
  for (let times = 0; times < 14; times++) await page.getByRole('button', { name: 'Larger' }).click()
  const touch = await touchScreen(page, browserName)
  const stamp = page.locator('.stamp')
  const start = (await stamp.boundingBox())!
  const finger = await touch(stamp, 0.3, 0.5)
  await finger.move(0.5, 0.5)
  const second = await touch(page.locator('.handle'), 0.5, 0.5)
  await second.move(4, 4)
  await finger.move(0.6, 0.5)
  await second.lift()
  await finger.lift()
  const end = (await stamp.boundingBox())!
  expect(end.width).toBeCloseTo(start.width, 0)
  expect(end.x - start.x).toBeCloseTo(start.width * 0.3, 0)
  expect(end.y).toBeCloseTo(start.y, 0)
})

test('small text can be moved and resized, also at the edge of a page', async ({ page }) => {
  // The whole page is in view, so nothing scrolls.
  await page.setViewportSize({ width: 1280, height: 1200 })
  await openEditor(page)
  await page.getByRole('button', { name: 'Add text' }).click()
  const sheet = (await page.locator('.stage canvas').boundingBox())!
  const stamp = page.locator('.stamp')
  const handle = page.locator('.handle')
  const boxes = async () => [(await stamp.boundingBox())!, (await handle.boundingBox())!] as const
  const drag = async (from: { x: number; y: number }, right: number, down: number) => {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x + right, from.y + down, { steps: 3 })
    await page.mouse.up()
  }
  for (const size of ['14', '4']) {
    await page.getByRole('spinbutton').fill(size)
    await page.keyboard.press('Tab')
    // Every corner of the text, and somewhere in the middle, moves it.
    for (const [x, y] of [[0.1, 0.1], [0.9, 0.9], [0.5, 0.5]] as const) {
      const [before] = await boxes()
      await drag({ x: before.x + before.width * x, y: before.y + before.height * y }, 15, 10)
      const [after] = await boxes()
      expect(after.x - before.x).toBeCloseTo(15, 0)
      expect(after.y - before.y).toBeCloseTo(10, 0)
      expect(after.width).toBeCloseTo(before.width, 1)
    }
  }
  const [small] = await boxes()
  const middle = { x: small.x + small.width / 2, y: small.y + small.height / 2 }
  // To the lower right corner, where the handle has to go to another side.
  await drag(middle, sheet.x + sheet.width - middle.x - 8, sheet.y + sheet.height - middle.y - 8)
  const [text, corner] = await boxes()
  expect(corner.width).toBeCloseTo(24, 0)
  expect(corner.x + corner.width <= text.x || corner.y + corner.height <= text.y).toBe(true)
  expect(corner.x + corner.width).toBeLessThanOrEqual(sheet.x + sheet.width)
  expect(corner.y + corner.height).toBeLessThanOrEqual(sheet.y + sheet.height)
  await drag({ x: corner.x + 12, y: corner.y + 12 }, -20, -20)
  const [larger] = await boxes()
  expect(larger.width).toBeGreaterThan(text.width * 2)
  expect(Math.abs(larger.x + larger.width - text.x - text.width)).toBeLessThanOrEqual(2)
})

test('a tap on an empty spot moves the selected text there', async ({ page, browserName }) => {
  await openEditor(page)
  await page.getByRole('button', { name: 'Add text' }).click()
  const sheet = page.locator('.stage canvas')
  const stamps = page.locator('.stamp')
  /** The middle of an item, as a part of the page. */
  const middle = async (index = 0) => {
    const [box, around] = [(await stamps.nth(index).boundingBox())!, (await sheet.boundingBox())!]
    return [(box.x + box.width / 2 - around.x) / around.width, (box.y + box.height / 2 - around.y) / around.height] as const
  }
  const tap = async (x: number, y: number, by: 'touch' | 'mouse' = 'touch') => {
    const { width, height } = (await sheet.boundingBox())!
    const position = { x: width * x, y: height * y }
    await (by === 'touch' ? sheet.tap({ position }) : sheet.click({ position }))
  }
  const isAt = async (x: number, y: number, index = 0) => {
    const [right, down] = await middle(index)
    expect(right).toBeCloseTo(x, 1)
    expect(down).toBeCloseTo(y, 1)
  }

  // The first tap only closes the keyboard, because the text field is active.
  const start = await middle()
  await tap(0.8, 0.2)
  await isAt(...start)
  for (const [x, y] of [[0.8, 0.2], [0.2, 0.8], [0.5, 0.5]] as const) {
    await tap(x, y)
    await isAt(x, y)
  }
  await tap(0.3, 0.6, 'mouse')
  await isAt(0.3, 0.6)

  // Moving a finger or the mouse over the page is not a tap.
  const touch = await touchScreen(page, browserName)
  const finger = await touch(sheet, 0.7, 0.7)
  await finger.move(0.7, 0.2)
  await finger.lift()
  const { x, y, width, height } = (await sheet.boundingBox())!
  await page.mouse.move(x + width * 0.7, y + height * 0.7)
  await page.mouse.down()
  await page.mouse.move(x + width * 0.9, y + height * 0.2)
  await page.mouse.up()
  await isAt(0.3, 0.6)

  // A tap on another item only selects it.
  await page.getByRole('button', { name: 'Add text' }).click()
  await page.keyboard.press('Tab')
  await stamps.first().click()
  await isAt(0.3, 0.6)
  await tap(0.6, 0.3)
  await isAt(0.6, 0.3)
  await stamps.first().focus()
  await page.keyboard.press('ArrowRight')
  await isAt(0.61, 0.3)

  // Also on a page that was turned after placing.
  await page.getByRole('button', { name: 'Back to all pages' }).click()
  await page.getByRole('button', { name: 'Rotate right' }).click()
  await page.getByRole('button', { name: 'Add text or signature' }).click()
  await stamps.first().click()
  await tap(0.25, 0.7)
  await isAt(0.25, 0.7)
})

test('a second finger does not change the crop', async ({ page, browserName }) => {
  const picture = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(1000, 500)
    canvas.getContext('2d')!.fillRect(0, 0, 1000, 500)
    return [...new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer())]
  })
  await openFiles(page, testFile('photo.png', Uint8Array.from(picture)))
  await page.getByRole('button', { name: 'Crop' }).click()
  const touch = await touchScreen(page, browserName)
  const photo = page.getByRole('img', { name: 'photo.png' })
  const area = page.locator('.crop')
  const [inner, outer] = [(await photo.boundingBox())!, (await area.boundingBox())!]
  const place = (x: number, y: number) =>
    [(inner.x + inner.width * x - outer.x) / outer.width, (inner.y + inner.height * y - outer.y) / outer.height] as const
  const finger = await touch(area, ...place(0.2, 0.2))
  await finger.move(...place(0.5, 0.5))
  const second = await touch(area, ...place(0.9, 0.1))
  await second.move(...place(0.8, 0.3))
  await finger.move(...place(0.7, 0.7))
  await second.lift()
  await finger.lift()
  for (const [name, value] of [['Left', 200], ['Top', 100], ['Width', 500], ['Height', 250]] as const) {
    const shown = Number(await page.getByRole('spinbutton', { name, exact: true }).inputValue())
    expect(Math.abs(shown - value)).toBeLessThanOrEqual(3)
  }
})
