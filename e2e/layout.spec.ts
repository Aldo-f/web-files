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
    const close = pane.getByRole('button', { name: 'Close file' })
    // Only up and down, because Save also moves to the side when "Not saved yet" goes away.
    const heights = async () => [(await save.boundingBox())!.y, (await close.boundingBox())!.y]
    const before = await heights()
    await save.click()
    await expect(page.getByText('Saved notes.txt.')).toBeVisible()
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
    await expect(page.getByText('Saved form.pdf.')).toBeVisible()
    await edit.click()
    await expect(pane.getByRole('button', { name: 'Rotate right' })).toBeVisible()
    expect(await coveredIn(pane)).toEqual([])
    await failTenFiles(page)
    expect(await coveredIn(pane)).toEqual([])
  })
}
