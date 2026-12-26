import type { Page } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { expect, makeTar, openFiles, test, testFile } from './fixtures'

const heading = (page: Page, name: string) => page.getByRole('main').getByRole('heading', { name, level: 2 })
const row = (page: Page, name: string) => page.locator('[data-entry]').filter({ hasText: name })
const field = (page: Page, name: string) => page.getByRole('textbox', { name: `Contents of ${name}` })
const startScreen = (page: Page) => page.locator('[data-entry], .list')

const box = () => testFile('box.tar', makeTar([['Folder/deep.txt', 'deep'], ['Folder/other.txt', 'other'], ['plain.txt', 'plain']]))

/** `page.goBack` waits for a page to load, and these steps stay on the page. */
const back = (page: Page) => page.evaluate(() => history.back())
const forward = (page: Page) => page.evaluate(() => history.forward())
const place = (page: Page) => page.evaluate(() => history.state.place as number)

test.beforeEach(async ({ page }) => {
  await page.goto('./licenses.txt')
  await page.goto('./')
})

async function openFolder(page: Page) {
  await openFiles(page, box(), testFile('loose.txt', 'loose'))
  await row(page, 'box.tar').click()
  await row(page, 'Folder').click()
  await expect(row(page, 'deep.txt')).toBeVisible()
}

test('Back closes the file, and goes back through folders and zips to the page before', async ({ page }) => {
  const address = page.url()
  await openFolder(page)
  await row(page, 'deep.txt').click()
  await expect(field(page, 'deep.txt')).toHaveContents('deep')
  await row(page, 'other.txt').click()
  await expect(field(page, 'other.txt')).toHaveContents('other')
  expect(page.url()).toBe(address)
  expect(await page.evaluate(() => JSON.stringify(history.state))).toMatch(/^\{"place":\d+\}$/)

  await back(page)
  await expect(field(page, 'other.txt')).toBeHidden()
  await expect(heading(page, 'Folder')).toBeAttached()
  await back(page)
  await expect(heading(page, 'box.tar')).toBeAttached()
  await back(page)
  await expect(heading(page, 'Opened files')).toBeAttached()
  await expect(row(page, 'loose.txt')).toBeVisible()
  await back(page)
  await expect(startScreen(page)).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Opened files/ })).toBeVisible()
  await back(page)
  await expect(page).toHaveURL(/licenses/)
})

test('Forward goes back in, and opens the file again', async ({ page }) => {
  await openFolder(page)
  await row(page, 'deep.txt').click()
  await expect(field(page, 'deep.txt')).toBeVisible()
  for (const name of ['Folder', 'box.tar', 'Opened files']) {
    await back(page)
    await expect(heading(page, name)).toBeAttached()
    await expect(field(page, 'deep.txt')).toBeHidden()
  }
  await forward(page)
  await expect(heading(page, 'box.tar')).toBeAttached()
  await forward(page)
  await expect(row(page, 'deep.txt')).toBeVisible()
  await forward(page)
  await expect(field(page, 'deep.txt')).toHaveContents('deep')
})

test('Back twice in a row takes two steps', async ({ page }) => {
  await openFolder(page)
  await page.evaluate(() => {
    history.back()
    history.back()
  })
  await expect(heading(page, 'Opened files')).toBeAttached()
  await expect.poll(() => place(page)).toBe(1)
})

test('closing a file with its button leaves no extra step', async ({ page }) => {
  await openFolder(page)
  await row(page, 'deep.txt').click()
  await page.getByRole('button', { name: 'Close file' }).click()
  await expect.poll(() => place(page)).toBe(3)
  await back(page)
  await expect(heading(page, 'box.tar')).toBeAttached()
})

test('Back asks about unsaved text, and stays when you keep editing', async ({ page }) => {
  await openFolder(page)
  await row(page, 'deep.txt').click()
  await field(page, 'deep.txt').fill('typed')
  await back(page)
  await expect(page.getByRole('alertdialog')).toBeVisible()
  // Back again does nothing while the question is open.
  await back(page)
  await page.getByRole('button', { name: 'Keep editing' }).click()
  await expect(page.getByRole('alertdialog')).toBeHidden()
  await expect(field(page, 'deep.txt')).toHaveContents('typed')
  await expect.poll(() => place(page)).toBe(4)

  await back(page)
  await page.getByRole('button', { name: 'Discard changes' }).click()
  await expect(field(page, 'deep.txt')).toBeHidden()
  await expect(heading(page, 'Folder')).toBeAttached()
  await expect.poll(() => place(page)).toBe(3)
})

test('Back asks before leaving a changed zip', async ({ page }) => {
  await openFolder(page)
  await row(page, 'deep.txt').focus()
  await page.keyboard.press('Delete')
  await expect(row(page, 'deep.txt')).toHaveCount(0)
  await back(page)
  await expect(heading(page, 'box.tar')).toBeAttached()
  await back(page)
  await page.getByRole('button', { name: 'Keep editing' }).click()
  await expect.poll(() => place(page)).toBe(2)
  await expect(heading(page, 'box.tar')).toBeAttached()
  await back(page)
  await page.getByRole('button', { name: 'Discard changes' }).click()
  await expect(heading(page, 'Opened files')).toBeAttached()

  // The changes are really gone.
  await forward(page)
  await forward(page)
  await expect(row(page, 'deep.txt')).toBeVisible()
})

test('Back does nothing while a task is running', async ({ page }) => {
  await openFolder(page)
  await page.evaluate(() => Object.assign(window, { showSaveFilePicker: () => new Promise(() => {}) }))
  await row(page, 'deep.txt').focus()
  await page.keyboard.press('Space')
  await page.getByRole('button', { name: 'Download', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible()
  await back(page)
  await expect.poll(() => place(page)).toBe(3)
  await expect(heading(page, 'Folder')).toBeAttached()
})

test('Back skips a folder that is gone', async ({ page }) => {
  await openFolder(page)
  await page.keyboard.press('Backspace')
  await expect(heading(page, 'box.tar')).toBeAttached()
  await row(page, 'Folder').focus()
  await page.keyboard.press('Delete')
  await expect(row(page, 'Folder')).toHaveCount(0)
  // The step before that is this zip, so one press goes on to where the zip is.
  await back(page)
  await page.getByRole('button', { name: 'Discard changes' }).click()
  await expect(heading(page, 'Opened files')).toBeAttached()
  await expect.poll(() => place(page)).toBe(1)
})

test('Back leaves the site after the page was loaded again', async ({ page }) => {
  await openFolder(page)
  await page.reload()
  await expect(page.getByRole('button', { name: 'Open files', exact: true })).toBeVisible()
  await back(page)
  await expect(page).toHaveURL(/licenses/)
})

test('Back closes a PDF in one step', async ({ page }) => {
  const document = await PDFDocument.create()
  document.addPage([200, 200])
  await openFiles(page, testFile('one.pdf', await document.save()), testFile('two.txt', 'two'))
  await row(page, 'one.pdf').click()
  await expect(page.getByRole('button', { name: 'Edit pages' })).toBeVisible()
  await back(page)
  await expect(page.getByRole('button', { name: 'Edit pages' })).toBeHidden()
  await expect(heading(page, 'Opened files')).toBeAttached()
})

for (const width of [390, 911, 1024]) {
  test(`shows a back button instead of the close button at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 })
    await openFolder(page)
    await row(page, 'deep.txt').click()
    await expect(field(page, 'deep.txt')).toHaveContents('deep')
    await expect(page.getByRole('button', { name: 'Close file' })).toBeHidden()
    const backButton = page.getByRole('button', { name: 'Back to Folder', exact: true })
    await expect(backButton).toBeVisible()
    await expect(backButton).toHaveText('Folder')
    await backButton.click()
    await expect(field(page, 'deep.txt')).toBeHidden()
    await expect(row(page, 'deep.txt')).toBeVisible()
  })
}

test('keeps the close button instead of the back button on a wide screen', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 })
  await openFolder(page)
  await row(page, 'deep.txt').click()
  await expect(page.getByRole('button', { name: 'Close file' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Back to Folder', exact: true })).toBeHidden()
})

test('the back button asks about unsaved text, and returns to the same row', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 })
  await openFolder(page)
  await row(page, 'deep.txt').click()
  await field(page, 'deep.txt').fill('typed')
  const backButton = page.getByRole('button', { name: 'Back to Folder', exact: true })
  await backButton.click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Keep editing' }).click()
  await expect(dialog).toBeHidden()
  await expect(field(page, 'deep.txt')).toHaveContents('typed')
  await backButton.click()
  await dialog.getByRole('button', { name: 'Discard changes' }).click()
  await expect(field(page, 'deep.txt')).toBeHidden()
  await expect(row(page, 'deep.txt')).toBeVisible()
})

test('a long folder name in the back button keeps the page in view', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 })
  const folder = 'Tax return 2025 documents and attachments from the accountant final'
  await openFiles(page, testFile('box.tar', makeTar([[`${folder}/deep.txt`, 'deep']])), testFile('loose.txt', 'loose'))
  await row(page, 'box.tar').click()
  await row(page, folder).click()
  await row(page, 'deep.txt').click()
  await expect(page.getByRole('button', { name: `Back to ${folder}`, exact: true })).toBeInViewport({ ratio: 1 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})
