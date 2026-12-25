import type { Locator, Page } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { expect, openFiles, test, testFile, type TestFile } from './fixtures'

const SCREENS = [[1366, 768], [1024, 768], [390, 844], [320, 640]] as const

async function makePdf(name: string, pages: number): Promise<TestFile> {
  const pdf = await PDFDocument.create()
  for (let page = 0; page < pages; page++) pdf.addPage([200, 200])
  return testFile(name, await pdf.save())
}

async function makePhoto(page: Page): Promise<TestFile> {
  const photo = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    Object.assign(canvas, { width: 60, height: 40 })
    canvas.getContext('2d')!.fillRect(0, 0, 60, 40)
    return canvas.toDataURL('image/png').split(',')[1]!
  })
  return testFile('photo.png', Buffer.from(photo, 'base64'))
}

/** What is wrong with the texts of the buttons next to each other: none, cut off, or over another one. */
const faultsIn = (tools: Locator) =>
  tools.evaluateAll((buttons) => {
    const boxes = buttons.map((button) => button.getBoundingClientRect())
    return buttons.flatMap((button, index) => {
      const name = button.getAttribute('aria-label') ?? button.textContent!
      const box = boxes[index]!
      const words = button.querySelector('span')
      const text = words?.getBoundingClientRect()
      const faults = []
      if (words && !name.toLowerCase().includes(words.textContent!.toLowerCase())) faults.push(`${name}: other words`)
      if (words ? !words.textContent!.trim() : !button.textContent!.trim()) faults.push(`${name}: no text`)
      if (text && (text.left < box.left - 0.5 || text.right > box.right + 0.5 || text.bottom > box.bottom)) faults.push(`${name}: cut off`)
      if (box.left < 0 || box.right > innerWidth) faults.push(`${name}: off screen`)
      const covers = boxes.some((other, at) =>
        at !== index && box.left < other.right - 0.5 && other.left < box.right - 0.5 && box.top < other.bottom - 0.5 && other.top < box.bottom - 0.5)
      if (covers) faults.push(`${name}: over another button`)
      return faults
    })
  })

for (const language of ['en', 'nl', 'fr', 'de']) {
  test(`every tool has a text that fits in ${language}`, async ({ page }) => {
    await page.goto('./')
    const photo = await makePhoto(page)
    await openFiles(page, await makePdf('one.pdf', 1), photo)
    await page.getByRole('combobox').selectOption(language)
    const tools = page.locator('footer button')
    const faults: string[] = []
    const check = async (where: Locator) => {
      for (const [width, height] of SCREENS) {
        await page.setViewportSize({ width, height })
        faults.push(...(await faultsIn(where)).map((fault) => `${width}: ${fault}`))
      }
      await page.setViewportSize({ width: 1366, height: 768 })
    }

    await page.getByRole('button', { name: 'photo.png', exact: true }).click()
    await expect(tools).toHaveCount(10)
    await check(tools)

    await page.getByRole('button', { name: 'one.pdf', exact: true }).click()
    await page.locator('.pdf-bar button').first().click()
    await expect(tools).toHaveCount(12)
    await check(tools)

    await page.locator('ol.pages button').click()
    await tools.nth(5).click()
    await page.locator('.stamp-editor .bar button').first().click()
    const stampTools = page.locator('.stamp-editor .row button')
    await expect(stampTools).toHaveCount(3)
    await check(stampTools)
    await check(page.locator('.stamp-editor .bar button'))
    expect(faults).toEqual([])
  })
}

test('opens the only page to sign with one click', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, await makePdf('one.pdf', 1))
  await page.getByRole('button', { name: 'one.pdf', exact: true }).click()
  await page.getByRole('button', { name: 'Add text or signature' }).click()
  await page.getByRole('button', { name: 'Add signature' }).click()
  await expect(page.getByRole('img', { name: /signature/i })).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('button', { name: 'Back to all pages' }).click()
  await expect(page.getByRole('button', { name: 'Add text or signature' })).toBeFocused()
})

test('goes back to the tool after looking at what is blacked out', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, await makePdf('one.pdf', 1))
  await page.getByRole('button', { name: 'one.pdf', exact: true }).click()
  await page.getByRole('button', { name: 'Add text or signature' }).click()
  await page.getByRole('button', { name: 'Black out', exact: true }).click()
  await page.getByRole('button', { name: 'Add a box' }).click()
  await page.getByRole('button', { name: 'Back to all pages' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('button', { name: 'Back to editing' }).click()
  await expect(page.getByRole('button', { name: 'Add text or signature' })).toBeFocused()
})

test('asks which page to write on', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, await makePdf('two.pdf', 2))
  await page.getByRole('button', { name: 'two.pdf', exact: true }).click()
  await page.getByRole('button', { name: 'Add text or signature' }).click()
  await expect(page.locator('.selecting')).toContainText('Click the page to write on.')
  await page.getByRole('button', { name: 'Page 2' }).click()
  await expect(page.getByRole('button', { name: 'Add signature' })).toBeVisible()
  await page.getByRole('button', { name: 'Back to all pages' }).click()
  await expect(page.getByRole('button', { name: 'Page 2' })).toHaveAttribute('aria-pressed', 'true')

  // After that a click selects a page again.
  await page.getByRole('button', { name: 'Page 2' }).click()
  await expect(page.locator('.selecting')).toContainText('Click a page to rotate, move, delete or sign it.')
  await page.getByRole('button', { name: 'Page 1' }).click()
  await expect(page.getByText('1 page selected')).toBeVisible()
})
