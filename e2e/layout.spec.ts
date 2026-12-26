import { type Locator, type Page } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { expect, openFiles, test, testFile } from './fixtures'

const WIDTHS = [390, 768, 1100, 1280, 1440]
const HEIGHT = 844
const manyFiles = Array.from({ length: 40 }, (_, index) => testFile(`file${index + 10}.txt`, 'text'))

const makePdf = async () => {
  const document = await PDFDocument.create()
  document.addPage([200, 200])
  document.addPage([200, 200])
  return testFile('form.pdf', await document.save())
}

/** Names of the buttons in this part that something else lies over, also after scrolling to them. */
const coveredIn = (part: Locator) =>
  part.locator('button, input, textarea').evaluateAll((controls) =>
    controls
      .filter((control) => {
        control.scrollIntoView({ block: 'center' })
        const { left, top, width, height } = control.getBoundingClientRect()
        const found = document.elementFromPoint(left + width / 2, top + height / 2)
        return control.checkVisibility({ contentVisibilityAuto: true }) && !control.contains(found)
      })
      .map((control) => control.getAttribute('aria-label') ?? control.textContent?.trim()),
  )

/** Makes the shown message as long as one about ten files that failed. */
const failTenFiles = (page: Page) =>
  page.locator('.toast > div').evaluate((message) => {
    const list = message.appendChild(document.createElement('ul'))
    // The styles of the app only apply to elements with its mark.
    for (const { name } of message.attributes) if (name.startsWith('data-v-')) list.setAttribute(name, '')
    for (let line = 1; line <= 10; line++) {
      list.appendChild(document.createElement('li')).textContent = `file${line}.txt: This name is already taken.`
    }
  })

test.beforeEach(async ({ page }) => {
  await page.goto('./')
})

for (const width of WIDTHS) {
  test(`a message covers nothing in the list at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: HEIGHT })
    await openFiles(page, ...manyFiles)
    await page.getByRole('button', { name: 'file10.txt', exact: true }).focus()
    await page.keyboard.press('Delete')
    await expect(page.getByText('Deleted file10.txt.')).toBeVisible()
    const main = page.getByRole('main')
    expect(await coveredIn(main)).toEqual([])
    await failTenFiles(page)
    expect(await coveredIn(main)).toEqual([])
    await page.getByRole('button', { name: 'file49.txt', exact: true }).click()
    await expect(page.getByRole('textbox', { name: 'Contents of file49.txt' })).toBeVisible()
  })

  test(`a message covers nothing in an editor, and moves no button, at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: HEIGHT })
    await openFiles(page, testFile('notes.txt', 'old'))
    const pane = page.locator('section')
    await pane.getByRole('textbox', { name: 'Contents of notes.txt' }).fill('new')
    const save = pane.getByRole('button', { name: 'Save', exact: true })
    const close = pane.getByRole('button', { name: width <= 1024 ? 'Back to Opened files' : 'Close file' })
    // Only up and down, because Save also moves to the side when "Not saved yet" goes away.
    const heights = async () => [(await save.boundingBox())!.y, (await close.boundingBox())!.y]
    const before = await heights()
    await save.click()
    await expect(page.getByText('Saved notes.txt in the working copy.')).toBeVisible()
    expect(await heights()).toEqual(before)
    expect(await coveredIn(pane)).toEqual([])
    await failTenFiles(page)
    expect(await coveredIn(pane)).toEqual([])
  })

  test(`a message covers nothing in the PDF editor at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: HEIGHT })
    await openFiles(page, await makePdf())
    const pane = page.locator('section')
    const edit = pane.getByRole('button', { name: 'Edit pages' })
    await edit.click()
    await pane.getByRole('button', { name: 'Page 1', exact: true }).click()
    await pane.getByRole('button', { name: 'Rotate right' }).click()
    await pane.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByText('Saved form.pdf in the working copy.')).toBeVisible()
    await edit.click()
    await expect(pane.getByRole('button', { name: 'Rotate right' })).toBeVisible()
    expect(await coveredIn(pane)).toEqual([])
    await failTenFiles(page)
    expect(await coveredIn(pane)).toEqual([])
  })
}

const LANGUAGES = ['en', 'nl', 'fr', 'de']
const SMALL_SCREENS = [
  { width: 375, height: 667 },
  { width: 640, height: 400 },
  { width: 320, height: 256 },
  { width: 683, height: 400 },
  { width: 1280, height: 400 },
]

const canScrollSideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)

for (const viewport of SMALL_SCREENS) {
  for (const language of LANGUAGES) {
    test(`the files can be used at ${viewport.width}x${viewport.height} in ${language}`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await openFiles(page, ...manyFiles.slice(0, 10), await makePdf())
      await page.getByRole('combobox').selectOption(language)
      const rows = page.locator('[data-entry]')
      const row = page.getByRole('button', { name: 'file15.txt', exact: true })
      await row.evaluate((item) => item.scrollIntoView({ block: 'center' }))
      const inView = await rows.evaluateAll((items) =>
        items.filter((item) => {
          const { top, bottom } = item.getBoundingClientRect()
          return top >= 0 && bottom <= innerHeight
        }).length,
      )
      expect(inView).toBeGreaterThanOrEqual(3)
      expect(await canScrollSideways(page)).toBe(false)

      await row.click()
      const pane = page.locator('section')
      await expect(pane.getByRole('textbox').first()).toBeInViewport()
      expect(await canScrollSideways(page)).toBe(false)
      expect(await coveredIn(pane)).toEqual([])
      await pane.locator('header .back:visible, header .close:visible').click()
      // Rounding can put a fraction of a pixel out of view, so less than a whole pixel may be missing.
      await expect(row).toBeInViewport({ ratio: 0.98 })

      await page.getByRole('button', { name: 'form.pdf', exact: true }).click()
      await pane.locator('.pdf-bar button').first().click()
      await expect(pane.locator('footer')).toBeAttached()
      expect(await coveredIn(pane)).toEqual([])
      expect(await canScrollSideways(page)).toBe(false)
    })
  }
}

test('Save stays under the pointer on a small screen when a message appears', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 360 })
  await openFiles(page, testFile('notes.txt', 'old'))
  const pane = page.locator('section')
  await pane.getByRole('textbox', { name: 'Contents of notes.txt' }).fill('new')
  const save = pane.getByRole('button', { name: 'Save', exact: true })
  await save.scrollIntoViewIfNeeded()
  const before = (await save.boundingBox())!
  await save.click()
  await expect(page.getByText('Saved notes.txt in the working copy.')).toBeInViewport()
  expect(Math.abs((await save.boundingBox())!.y - before.y)).toBeLessThan(2)
  // Playwright may scroll before a click on an element, and a person doesn't.
  const dismiss = (await page.getByRole('button', { name: 'Dismiss' }).boundingBox())!
  await page.mouse.click(dismiss.x + dismiss.width / 2, dismiss.y + dismiss.height / 2)
  await expect(page.getByText('Saved notes.txt in the working copy.')).toBeHidden()
  expect(Math.abs((await save.boundingBox())!.y - before.y)).toBeLessThan(2)
})

test('the messages stay in view while the page scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openFiles(page, ...manyFiles)
  await page.getByRole('button', { name: 'file10.txt', exact: true }).focus()
  await page.keyboard.press('Delete')
  for (const y of [0, 500, 100_000]) {
    await page.evaluate((position) => window.scrollTo(0, position), y)
    await expect(page.getByText('Deleted file10.txt.')).toBeInViewport({ ratio: 1 })
  }
})

const makePhoto = async (page: Page) => {
  const photo = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 600
    canvas.getContext('2d')!.fillRect(0, 0, 600, 600)
    return canvas.toDataURL('image/png').split(',')[1]!
  })
  return testFile('photo.png', Buffer.from(photo, 'base64'))
}

for (const viewport of SMALL_SCREENS) {
  test(`the tools of the editors can be reached at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await openFiles(page, testFile('notes.txt', 'text'), await makePhoto(page), await makePdf())
    const pane = page.locator('section')
    const open = async (name: string) => {
      const close = pane.locator('header .back:visible, header .close:visible')
      if (await close.isVisible()) await close.click()
      await page.getByRole('button', { name, exact: true }).click()
    }
    const allReachable = async () => {
      expect(await coveredIn(pane)).toEqual([])
      expect(await canScrollSideways(page)).toBe(false)
    }

    await open('notes.txt')
    await pane.getByRole('button', { name: 'Find and replace' }).click()
    await pane.getByText('Check that a download is intact').click()
    await allReachable()

    await open('photo.png')
    await pane.getByRole('button', { name: 'Crop' }).click()
    await allReachable()

    await open('form.pdf')
    await pane.getByRole('button', { name: 'Edit pages' }).click()
    await pane.getByRole('button', { name: 'Page 1', exact: true }).click()
    await pane.getByRole('button', { name: 'Add text or signature' }).click()
    await pane.getByRole('button', { name: 'Add signature' }).click()
    await allReachable()
    await pane.getByRole('button', { name: 'Add text' }).click()
    await allReachable()
  })
}

test('the buttons in the sidebar stay inside it in every language', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 })
  for (const language of ['en', 'nl', 'fr', 'de']) {
    await page.getByRole('combobox').selectOption(language)
    const outside = await page.locator('aside .add').evaluate((group) => {
      const { right } = group.getBoundingClientRect()
      return [...group.querySelectorAll('.button')].filter((button) => button.getBoundingClientRect().right > right + 0.5).length
    })
    expect(outside, language).toBe(0)
  }
})
