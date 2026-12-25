import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'
import { cameraDetails, jpgWithDetails } from './pictureFiles'

const WIDTH = 600
const HEIGHT = 400

/** White on the left and black on the right, with green dots as private details. */
async function makePicture(page: Page, type: string) {
  const bytes = await page.evaluate(async ({ type, width, height }) => {
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d')!
    context.fillStyle = '#fff'
    context.fillRect(0, 0, width / 2, height)
    context.fillStyle = '#000'
    context.fillRect(width / 2, 0, width / 2, height)
    context.fillStyle = '#0f0'
    for (let x = 0; x < width; x += 20) for (let y = 0; y < height; y += 20) context.fillRect(x, y, 6, 6)
    return [...new Uint8Array(await (await canvas.convertToBlob({ type })).arrayBuffer())]
  }, { type, width: WIDTH, height: HEIGHT })
  return Uint8Array.from(bytes)
}

type Area = [left: number, top: number, width: number, height: number]

/** The highest value of each color in a part of the picture on screen, and how many pixels are clearly red or white. */
const colorsIn = (page: Page, selector: string, area: Area) =>
  page.locator(selector).evaluate(async (element, [left, top, width, height]) => {
    const picture = element as HTMLImageElement | HTMLCanvasElement
    if (picture instanceof HTMLImageElement) await picture.decode()
    const context = new OffscreenCanvas(width, height).getContext('2d')!
    context.drawImage(picture, -left, -top)
    const { data } = context.getImageData(0, 0, width, height)
    let [most, red, white] = [0, 0, 0]
    for (let at = 0; at < data.length; at += 4) {
      const [r, g, b] = [data[at]!, data[at + 1]!, data[at + 2]!]
      most = Math.max(most, r, g, b)
      if (r > 150 && g < 60 && b < 60) red++
      if (Math.min(r, g, b) > 240) white++
    }
    return { most, red, white }
  }, area)

async function drag(page: Page, from: [number, number], to: [number, number]) {
  const picture = page.locator('.stage img:visible, .stage canvas[role=img]:visible')
  const box = (await picture.boundingBox())!
  const at = ([x, y]: [number, number]) => [box.x + (x * box.width) / WIDTH, box.y + (y * box.height) / HEIGHT] as const
  await page.mouse.move(...at(from))
  await page.mouse.down()
  await page.mouse.move(...at(to), { steps: 4 })
  await page.mouse.up()
}

const tool = (page: Page, name: string) => page.locator('footer').getByRole('button', { name })
const save = (page: Page) => page.getByRole('button', { name: 'Save', exact: true })

test.beforeEach(async ({ page }) => {
  await page.goto('./')
})

test('covers several parts, each with its own step back', async ({ page }) => {
  await openFiles(page, testFile('letter.png', await makePicture(page, 'image/png')))
  await tool(page, 'Cover a part').click()
  const cover = page.getByRole('button', { name: 'Cover this part' })
  await expect(cover).toBeDisabled()
  await drag(page, [40, 40], [140, 140])
  await cover.click()
  await expect(page.getByText(/^Covered a part of/)).toBeAttached()

  // With only the keyboard.
  for (const [name, value] of [['Left', '200'], ['Top', '100'], ['Width', '50'], ['Height', '60']] as const) {
    await page.getByRole('spinbutton', { name, exact: true }).fill(value)
  }
  await page.keyboard.press('Enter')
  const isCovered = async (area: Area) => (await colorsIn(page, '.stage canvas', area)).most === 0
  await expect.poll(() => isCovered([200, 100, 50, 60])).toBe(true)
  expect(await isCovered([45, 45, 90, 90])).toBe(true)

  const undo = tool(page, 'Undo last change')
  await undo.click()
  expect(await isCovered([200, 100, 50, 60])).toBe(false)
  expect(await isCovered([45, 45, 90, 90])).toBe(true)
  await undo.press('Control+z')
  await expect(undo).toBeDisabled()
  await expect(save(page)).toBeDisabled()
  await expect(page.locator('.stage img')).toBeVisible()
})

test('leaves nothing of a covered part in the saved file', async ({ page }) => {
  for (const [name, type] of [['letter.png', 'image/png'], ['letter.jpg', 'image/jpeg']] as const) {
    await page.goto('./')
    const picture = await makePicture(page, type)
    await openFiles(page, testFile(name, type === 'image/png' ? picture : jpgWithDetails(picture, cameraDetails(1))))
    await tool(page, 'Rotate right').click()
    await tool(page, 'Rotate left').click()
    await tool(page, 'Cover a part').click()
    await page.getByRole('spinbutton', { name: 'Width', exact: true }).fill('200')
    await page.getByRole('spinbutton', { name: 'Height', exact: true }).fill('160')
    // Saving applies what is on screen.
    await save(page).click()
    await expect(page.getByText(`Saved ${name} in the working copy.`)).toBeVisible()
    // A JPG mixes the colors a little at the edge.
    const inner: Area = type === 'image/png' ? [0, 0, 200, 160] : [0, 0, 176, 144]
    expect((await colorsIn(page, '.stage img', inner)).most).toBeLessThanOrEqual(type === 'image/png' ? 0 : 2)
    expect((await colorsIn(page, '.stage img', [220, 200, 60, 60])).most).toBeGreaterThan(200)

    const download = page.waitForEvent('download')
    await page.locator('section').getByRole('button', { name: 'Download', exact: true }).click()
    const saved = await readFile(await (await download).path(), 'latin1')
    for (const word of ['Phone X', '2024', 'AUTHOR', 'SECOND PHOTO']) expect(saved).not.toContain(word)
  }
})

test('adds text and an arrow that show on light and dark', async ({ page }) => {
  await openFiles(page, testFile('letter.png', await makePicture(page, 'image/png')))
  await tool(page, 'Add text').click()
  const words = page.getByRole('textbox', { name: 'Text', exact: true })
  await expect(words).toBeFocused()
  await words.fill('Look here')
  await page.getByRole('spinbutton', { name: 'Text size' }).fill('60')
  await drag(page, [20, 390], [300, 100])
  await page.locator('form').getByRole('button', { name: 'Add text' }).click()
  await expect(words).toHaveValue('')

  await tool(page, 'Add arrow').click()
  await drag(page, [100, 300], [500, 300])
  // The picture shows through while the arrow isn't applied yet.
  await expect(page.locator('.marks')).toHaveCSS('background-image', 'none')
  await expect(page.locator('.marks')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await page.screenshot({ path: test.info().outputPath('arrow.png') })
  await save(page).click()
  await expect(page.getByText('Saved letter.png in the working copy.')).toBeVisible()

  // Red on both halves, and a white edge on the black one.
  for (const area of [[200, 60, 95, 90], [110, 280, 180, 40]] as Area[]) {
    expect((await colorsIn(page, '.stage img', area)).red).toBeGreaterThan(200)
  }
  for (const area of [[305, 60, 95, 90], [310, 280, 180, 40]] as Area[]) {
    const { red, white } = await colorsIn(page, '.stage img', area)
    expect(red).toBeGreaterThan(200)
    expect(white).toBeGreaterThan(200)
  }
})
