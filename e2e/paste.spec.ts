import type { Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'

const rows = (page: Page) => page.locator('[data-row]')
const status = (page: Page) => page.locator('.status')
const area = (page: Page) => page.locator('.editor .cm-content')

/** Pastes on what has focus, as the browser does after Ctrl + V. */
const paste = (page: Page, text: string, picture = false) =>
  page.evaluate(
    ([copied, hasPicture]) => {
      const clipboardData = new DataTransfer()
      if (copied) clipboardData.setData('text/plain', copied)
      if (hasPicture) clipboardData.items.add(new File(['png'], 'image.png', { type: 'image/png' }))
      // Firefox leaves out the contents of a ClipboardEvent that a page makes.
      const event = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData })
      ;(document.activeElement ?? document.body).dispatchEvent(event)
      return event.defaultPrevented
    },
    [text, picture] as const,
  )

test.beforeEach(async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('a.txt', 'a'), testFile('b.txt', 'b'))
  await page.getByRole('button', { name: 'Close file' }).click({ timeout: 2000 }).catch(() => {})
  await expect(rows(page)).toHaveCount(2)
})

test('makes a new text file, opens it, and never replaces one', async ({ page }) => {
  await page.getByRole('button', { name: 'New text file' }).click()
  const question = page.getByRole('dialog', { name: 'New text file' })
  await question.getByLabel('Name').fill('a')
  await question.getByRole('button', { name: 'Create file' }).click()
  await expect(question).toBeVisible()
  await question.getByLabel('Name').fill('list')
  await question.getByRole('button', { name: 'Create file' }).click()
  await expect(page.getByLabel('Contents of list.txt')).toHaveContents('')
  await area(page).fill('milk')
  await page.locator('.editor').getByRole('button', { name: 'Save' }).click()
  await expect(page.locator('.editor').getByText('Not saved yet')).toHaveCount(0)
  await expect(rows(page)).toHaveCount(3)

  // What was typed since may not be lost.
  const undo = page.getByRole('button', { name: 'Undo', exact: true })
  await expect(undo).toHaveAttribute('title', /Undo new file list\.txt/)
  await undo.click()
  await expect(status(page)).toContainText('You changed it since, so it stays.')
  await expect(rows(page)).toHaveCount(3)
})

test('adds a pasted screenshot with a name, and takes it back', async ({ page }) => {
  expect(await paste(page, '', true)).toBe(true)
  await expect(status(page)).toContainText(/Created Screenshot \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d\.png\./)
  await expect(rows(page)).toHaveCount(3)
  await status(page).getByRole('button', { name: 'Undo' }).click()
  await expect(rows(page)).toHaveCount(2)
})

test('puts pasted text in a file that opens', async ({ page }) => {
  await paste(page, 'hello\nthere')
  await expect(area(page)).toHaveContents('hello\nthere')
  await expect(rows(page).filter({ hasText: 'Pasted text' })).toHaveCount(1)
})

test('leaves pasting in a field and during a question alone', async ({ page }) => {
  await page.getByRole('searchbox').focus()
  expect(await paste(page, 'a')).toBe(false)
  await rows(page).getByRole('button', { name: /a\.txt/ }).first().click()
  await area(page).focus()
  expect(await paste(page, 'a')).toBe(false)
  await page.getByRole('button', { name: 'New folder' }).click()
  await page.getByRole('dialog', { name: 'New folder' }).getByRole('button', { name: 'Cancel' }).focus()
  expect(await paste(page, 'a')).toBe(false)
  await expect(rows(page)).toHaveCount(2)
})

test('works with the real clipboard and Ctrl + V', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'Only Chromium lets a test fill the clipboard')
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(4, 4)
    canvas.getContext('2d')!.fillRect(0, 0, 4, 4)
    const picture = await canvas.convertToBlob({ type: 'image/png' })
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': picture })])
  })
  await page.keyboard.press('Control+V')
  await expect(rows(page).filter({ hasText: /Screenshot .*\.png/ })).toHaveCount(1)
})
