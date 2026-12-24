import type { Locator, Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'

/** The contrast between the mark on an active item and what is behind it, or 0 without a mark. */
function markContrast(item: Locator) {
  return item.evaluate((element) => {
    const mark = getComputedStyle(element, '::after')
    if (mark.content === 'none' || !parseFloat(mark.borderInlineStartWidth)) return 0
    const context = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d')!
    /** The real color, also for one with transparency or in another notation. */
    const luminance = (...colors: string[]) => {
      for (const color of colors) {
        context.fillStyle = color
        context.fillRect(0, 0, 1, 1)
      }
      const [red, green, blue] = [...context.getImageData(0, 0, 1, 1).data].map((value) => {
        const part = value / 255
        return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!
    }
    const behind: string[] = []
    for (let box: Element | null = element; box; box = box.parentElement) behind.unshift(getComputedStyle(box).backgroundColor)
    const [light, dark] = [luminance(...behind), luminance(...behind, mark.borderInlineStartColor)].sort((a, b) => b - a)
    return (light! + 0.05) / (dark! + 0.05)
  })
}

async function openPicture(page: Page) {
  await page.goto('./')
  const data = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 60, height: 40 })
    canvas.getContext('2d')!.fillRect(0, 0, 60, 40)
    return canvas.toDataURL('image/png').split(',')[1]!
  })
  await openFiles(page, testFile('photo.png', Buffer.from(data, 'base64')), testFile('b.txt', 'b'))
  await page.getByRole('button', { name: 'photo.png', exact: true }).click()
  await page.getByRole('button', { name: 'Crop', exact: true }).click()
}

for (const look of [{ colorScheme: 'light' }, { colorScheme: 'dark' }, { forcedColors: 'active' }] as const) {
  test(`marks what is active with ${Object.values(look)[0]} colors`, async ({ page }) => {
    await page.emulateMedia(look)
    await openPicture(page)
    const crop = page.getByRole('button', { name: 'Crop', exact: true })
    const active = {
      location: page.locator('aside li').filter({ hasText: 'Opened files' }),
      file: page.locator('tr', { hasText: 'photo.png' }).locator('td').first(),
      list: page.getByRole('button', { name: 'List', exact: true }),
      crop,
    }
    for (const [name, item] of Object.entries(active)) expect(await markContrast(item), name).toBeGreaterThanOrEqual(3)
    expect(await markContrast(page.locator('tr', { hasText: 'b.txt' }).locator('td').first())).toBe(0)
    expect(await markContrast(page.getByRole('button', { name: 'Resize', exact: true }))).toBe(0)

    await page.getByRole('button', { name: 'Thumbnails' }).click()
    expect(await markContrast(page.locator('.grid li', { hasText: 'photo.png' }))).toBeGreaterThanOrEqual(3)
    const other = page.locator('.grid li', { hasText: 'b.txt' })
    expect(await markContrast(other)).toBe(0)

    // A button with a border of its own, like those for the sheets of a workbook.
    await other.locator('[data-entry]').click()
    const find = page.getByRole('button', { name: 'Find and replace' })
    expect(await markContrast(find)).toBe(0)
    await find.click()
    expect(await markContrast(find)).toBeGreaterThanOrEqual(3)
  })
}
