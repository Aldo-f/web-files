import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { expect, openFiles, test, testFile } from './fixtures'

const pane = (page: Page) => page.locator('section[aria-labelledby=pane-title]')
const title = (page: Page) => page.locator('#pane-title')
const button = (page: Page, name: string) => pane(page).getByRole('button', { name, exact: true })
const stage = (page: Page) => page.locator('.stage')

/** A picture of 1200 x 900 with a different color for each name. */
async function picture(page: Page, name: string) {
  const data = await page.evaluate((color) => {
    const canvas = document.createElement('canvas')
    Object.assign(canvas, { width: 1200, height: 900 })
    const context = canvas.getContext('2d')!
    context.fillStyle = color
    context.fillRect(0, 0, 1200, 900)
    return canvas.toDataURL('image/png').split(',')[1]!
  }, `#${name.charCodeAt(0).toString(16)}8040`)
  return testFile(name, Buffer.from(data, 'base64'))
}

async function openPictures(page: Page) {
  await page.goto('./')
  await openFiles(page, await picture(page, 'a.png'), await picture(page, 'b.png'), testFile('c.txt', 'text'), await picture(page, 'd.png'))
  await page.getByRole('columnheader', { name: 'Name' }).getByRole('button').click()
  await page.getByRole('button', { name: 'b.png', exact: true }).click()
  await expect(stage(page).locator('img')).toBeVisible()
}

async function openStamps(page: Page) {
  const pdf = await PDFDocument.create()
  pdf.addPage([595, 842])
  await page.goto('./')
  await openFiles(page, testFile('a.pdf', await pdf.save()))
  await button(page, 'Edit pages').click()
  await page.getByRole('button', { name: 'Page 1' }).click()
  await page.getByRole('button', { name: 'Add text or signature' }).click()
}

test('goes to the previous and next file in the order of the list', async ({ page }) => {
  await openPictures(page)
  await button(page, 'Next file').click()
  await expect(title(page)).toContainText('c.txt')
  await expect(button(page, 'Next file')).toBeFocused()
  await page.locator('.editor .cm-content').fill('new')
  await button(page, 'Next file').click()
  // Nothing that was typed is lost without a question.
  await page.getByRole('alertdialog').getByRole('button', { name: 'Keep editing' }).click()
  await expect(title(page)).toContainText('c.txt')
  await button(page, 'Next file').click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click()
  await expect(title(page)).toContainText('d.png')
  await expect(button(page, 'Next file')).toHaveAttribute('aria-disabled', 'true')
  await page.getByRole('columnheader', { name: 'Name' }).getByRole('button').click()
  await button(page, 'Next file').click()
  await expect(title(page)).toContainText('c.txt')
})

test('looks through pictures with the arrow keys', async ({ page }) => {
  await openPictures(page)
  await stage(page).focus()
  await page.keyboard.press('ArrowLeft')
  await expect(title(page)).toContainText('a.png')
  await expect(stage(page)).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(title(page)).toContainText('b.png')
  await expect(stage(page)).toBeFocused()
})

test('shows a picture at 100%, and moves it with the mouse and the keyboard', async ({ page }) => {
  await openPictures(page)
  await page.getByRole('button', { name: /Back to 100%/ }).click()
  const width = () => stage(page).locator('img').evaluate((image) => Math.round(image.getBoundingClientRect().width))
  await expect.poll(width).toBe(1200)
  const left = () => stage(page).evaluate((element) => Math.round(element.scrollLeft))
  const middle = await left()
  expect(middle).toBeGreaterThan(100)
  const { x, y, width: wide, height } = (await stage(page).boundingBox())!
  await page.mouse.move(x + wide / 2, y + height / 2)
  await page.mouse.down()
  await page.mouse.move(x + wide / 2 - 60, y + height / 2)
  await page.mouse.up()
  expect(await left()).toBe(middle + 60)
  await stage(page).focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(left).toBeGreaterThan(middle + 60)
  await expect(title(page)).toContainText('b.png')
  const { violations } = await new AxeBuilder({ page }).analyze()
  expect(violations.map(({ id }) => id)).toEqual([])

  await page.getByRole('button', { name: 'Crop', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Zoom in' })).toHaveCount(0)
  await expect.poll(width).toBeLessThan(wide + 1)
})

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 700 }]) {
  test(`shows only the file in the large view at ${viewport.width} px`, async ({ page }) => {
    await openPictures(page)
    await page.setViewportSize(viewport)
    const before = (await stage(page).boundingBox())!.width
    await button(page, 'Large view').focus()
    await page.keyboard.press('Enter')
    await expect(page.locator('aside')).toBeHidden()
    await expect(page.locator('.folder')).toBeHidden()
    if (viewport.width > 1000) expect((await stage(page).boundingBox())!.width).toBeGreaterThan(before * 2)
    await expect(button(page, 'Show list')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(button(page, 'Large view')).toBeFocused()
    await expect(page.locator('aside')).toBeVisible()

    await button(page, 'Large view').click()
    await button(page, 'Delete').click()
    await expect(title(page)).toContainText('c.txt')
    await expect(button(page, 'Show list')).toBeVisible()
    await button(page, viewport.width > 1024 ? 'Close file' : 'Back to Opened files').click()
    await expect(page.locator('.folder')).toBeVisible()
    await expect(page.locator('[data-row]')).toHaveCount(3)
  })
}

test('text on a page is large enough to read at 1280 x 800, and keeps its place at every zoom', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await openStamps(page)
  await page.getByRole('button', { name: 'Add text', exact: true }).click()
  const stamp = page.locator('.stamp')
  const zoomIn = page.getByRole('button', { name: 'Zoom in' })
  const fontSize = () => stamp.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))
  /** Where it is on the page, as parts of the page. */
  const place = () =>
    stamp.evaluate((element) => {
      const [own, sheet] = [element.getBoundingClientRect(), element.closest('.page')!.getBoundingClientRect()]
      return [(own.x - sheet.x) / sheet.width, (own.y - sheet.y) / sheet.height]
    })
  const start = await place()
  for (const _ of [1, 2, 3]) await zoomIn.click()
  await expect.poll(fontSize).toBeGreaterThanOrEqual(16)
  const zoomed = await place()
  for (const index of [0, 1]) expect(zoomed[index]).toBeCloseTo(start[index]!, 2)

  // Dragging follows the mouse exactly, also when the page is larger than the pane.
  await stamp.scrollIntoViewIfNeeded()
  const box = (await stamp.boundingBox())!
  const sheet = (await page.locator('.sheet').boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 50, box.y + box.height / 2 + 40)
  await page.mouse.up()
  const dragged = await place()
  expect(dragged[0]).toBeCloseTo(zoomed[0]! + 50 / sheet.width, 2)
  expect(dragged[1]).toBeCloseTo(zoomed[1]! + 40 / sheet.height, 2)

  await stamp.focus()
  await page.keyboard.press('ArrowDown')
  await expect.poll(async () => (await place())[1]).toBeCloseTo(dragged[1]! + 0.01, 3)
  // What is moved with the keyboard stays in view.
  for (let count = 0; count < 60; count++) await page.keyboard.press('ArrowDown')
  await expect(stamp).toBeInViewport()
  await page.getByRole('button', { name: /Back to 100%/ }).click()
  expect((await place())[0]).toBeCloseTo(dragged[0]!, 2)
})

for (const what of ['text', 'box'] as const) {
  test(`the page scrolls along when a ${what} is dragged past its edge`, async ({ page }) => {
    await openStamps(page)
    const stamp = page.locator('.stamp')
    await page.getByRole('button', { name: what === 'text' ? 'Add text' : 'Black out', exact: true }).click()
    // The pane cuts off what is below it.
    const view = await stage(page).evaluate((element) => {
      const [own, around] = [element.getBoundingClientRect(), element.closest('.body')!.getBoundingClientRect()]
      return { x: own.x, y: own.y, height: Math.min(own.bottom, around.bottom) - own.y }
    })
    if (what === 'text') {
      const { x, y, width, height } = (await stamp.boundingBox())!
      await page.mouse.move(x + width / 2, y + height / 2)
    } else {
      await page.mouse.move(view.x + 60, view.y + view.height / 2)
    }
    await page.mouse.down()
    await page.mouse.move(view.x + 200, Math.min(view.y + view.height + 20, 719), { steps: 4 })
    // Without moving the mouse any further.
    await expect.poll(() => stage(page).evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(2)
    await page.mouse.move(view.x + 200, view.y + view.height - 40)
    const { y, height } = (await stamp.boundingBox())!
    const pointed = what === 'text' ? y + height / 2 : y + height
    expect(Math.abs(pointed - (view.y + view.height - 40))).toBeLessThan(3)
    await page.mouse.up()
    await expect(stamp).toBeFocused()
  })
}

test.describe('with a finger', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 700 } })

  test('moves an enlarged picture', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Only Chromium can send real touches.')
    await openPictures(page)
    await page.getByRole('button', { name: /Back to 100%/ }).tap()
    const left = () => stage(page).evaluate((element) => element.scrollLeft)
    await expect.poll(left).toBeGreaterThan(100)
    const before = await left()
    const { x, y, width, height } = (await stage(page).boundingBox())!
    const session = await page.context().newCDPSession(page)
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', moved = 0) =>
      session.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: x + width / 2 - moved, y: y + height / 2 }] })
    await send('touchStart')
    for (const moved of [20, 40, 60, 80, 100]) await send('touchMove', moved)
    await send('touchEnd')
    await expect.poll(left).toBeGreaterThan(before + 40)
  })
})
