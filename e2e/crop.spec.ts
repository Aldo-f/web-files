import type { Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'

const WIDTH = 1200
const HEIGHT = 800

const field = (page: Page, name: string) => page.getByRole('spinbutton', { name, exact: true })
const areaOf = async (page: Page) =>
  Promise.all(['Left', 'Top', 'Width', 'Height'].map(async (name) => Number(await field(page, name).inputValue())))

/** Drags between places in the picture, in its own pixels. */
async function drag(page: Page, from: [number, number], to: [number, number]) {
  const box = (await page.locator('.stage img').boundingBox())!
  const at = ([x, y]: [number, number]) => [box.x + (x * box.width) / WIDTH, box.y + (y * box.height) / HEIGHT] as const
  await page.mouse.move(...at(from))
  await page.mouse.down()
  await page.mouse.move(...at(to), { steps: 4 })
  await page.mouse.up()
}

/** A pixel on screen is a few in the picture. */
async function expectArea(page: Page, wanted: number[]) {
  const found = await areaOf(page)
  found.forEach((value, index) => expect(Math.abs(value - wanted[index]!), `${found} is not ${wanted}`).toBeLessThanOrEqual(8))
}

test.beforeEach(async ({ page }) => {
  await page.goto('./')
  const picture = await page.evaluate(async ([width, height]) => {
    const canvas = new OffscreenCanvas(width!, height!)
    canvas.getContext('2d')!.fillRect(0, 0, width!, height!)
    return [...new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer())]
  }, [WIDTH, HEIGHT])
  await openFiles(page, testFile('photo.png', Uint8Array.from(picture)))
  await page.getByRole('button', { name: 'Crop' }).click()
})

test('adjusts and moves the crop frame after the first drag', async ({ page }) => {
  await drag(page, [300, 200], [900, 600])
  await expectArea(page, [300, 200, 600, 400])
  await drag(page, [900, 400], [1000, 100])
  await expectArea(page, [300, 200, 700, 400])
  await drag(page, [300, 200], [200, 100])
  await expectArea(page, [200, 100, 800, 500])
  await drag(page, [600, 600], [600, 500])
  await expectArea(page, [200, 100, 800, 400])
  await drag(page, [400, 250], [500, 350])
  await expectArea(page, [300, 200, 800, 400])
  // The frame stops at the edge.
  await drag(page, [600, 400], [1190, 790])
  await expectArea(page, [400, 400, 800, 400])
  // Outside it, a new one starts.
  await drag(page, [100, 100], [250, 300])
  await expectArea(page, [100, 100, 150, 200])

  await field(page, 'Width').fill('300')
  await page.keyboard.press('Enter')
  await expect.poll(() => page.locator('.stage canvas').evaluate((canvas: HTMLCanvasElement) => canvas.width)).toBe(300)
})

test('keeps a fixed shape while the frame changes', async ({ page }) => {
  const shape = page.getByRole('combobox', { name: 'Shape' })
  const isPassport = async () => {
    const [, , width, height] = await areaOf(page)
    expect(Math.abs(width! - (height! * 35) / 45)).toBeLessThanOrEqual(1)
    return width!
  }
  await shape.selectOption('Passport photo 35 × 45')
  expect(await areaOf(page)).toEqual([289, 0, 622, 800])
  await shape.selectOption('Square')
  expect(await areaOf(page)).toEqual([200, 0, 800, 800])
  await shape.selectOption('Passport photo 35 × 45')
  await drag(page, [911, 800], [500, 700])
  const small = await isPassport()
  await drag(page, [289, 350], [100, 350])
  expect(await isPassport()).toBeGreaterThan(small)
  await field(page, 'Height').fill('450')
  await page.keyboard.press('Tab')
  expect((await areaOf(page)).slice(2)).toEqual([350, 450])
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.stage img')).toHaveJSProperty('naturalWidth', 350)
  await expect(page.locator('.stage img')).toHaveJSProperty('naturalHeight', 450)
})

test('the handles stay large enough and apart, also around a small frame', async ({ page }) => {
  const sides: [string, string][] = [['0', '1'], [String(WIDTH - 1), '1'], ['600', '1'], ['0', String(WIDTH)]]
  for (const [left, width] of sides) {
    // From the back, because the place limits the size.
    for (const [name, value] of [['Left', left], ['Top', '0'], ['Width', width], ['Height', '1']] as const) {
      await field(page, name).fill(value)
      await page.keyboard.press('Tab')
    }
    const outer = (await page.locator('.crop').boundingBox())!
    const boxes = await Promise.all((await page.locator('.handle').all()).map(async (handle) => (await handle.boundingBox())!))
    expect(boxes).toHaveLength(8)
    boxes.forEach((box, index) => {
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(24)
      expect(box.x).toBeGreaterThanOrEqual(outer.x - 0.5)
      expect(box.y).toBeGreaterThanOrEqual(outer.y - 0.5)
      expect(box.x + box.width).toBeLessThanOrEqual(outer.x + outer.width + 0.5)
      expect(box.y + box.height).toBeLessThanOrEqual(outer.y + outer.height + 0.5)
      for (const other of boxes.slice(index + 1)) {
        expect(Math.max(Math.abs(box.x - other.x), Math.abs(box.y - other.y))).toBeGreaterThanOrEqual(24)
      }
    })
    await field(page, 'Left').fill('0')
    await page.keyboard.press('Tab')
  }
})
