import type { Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'

test.beforeEach(async ({ page }) => {
  await page.goto('./')
})

test('says what to do about a damaged zip, without covering the list on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openFiles(page, testFile('broken.zip', 'not a zip'), testFile('a.txt', 'a'))
  await page.getByRole('button', { name: 'broken.zip', exact: true }).click()
  await expect(page.getByText('Download it again, or ask the sender for a new copy.')).toBeVisible()
  await page.locator('.toast .icon-button').click()

  for (const language of ['en', 'nl', 'fr', 'de']) {
    await page.getByRole('combobox').selectOption(language)
    await page.getByRole('button', { name: 'broken.zip', exact: true }).click()
    const toast = page.locator('.toast')
    await expect(toast).toBeVisible()
    const { x, width, height } = (await toast.boundingBox())!
    expect(x, language).toBeGreaterThanOrEqual(0)
    expect(x + width, language).toBeLessThanOrEqual(390)
    expect(height, language).toBeLessThan(844 / 3)
    await toast.locator('.icon-button').click()
  }
})

test('offers to search below when no name here matches', async ({ page }) => {
  await openFiles(page, testFile('a.txt', 'a'))
  await page.getByRole('searchbox').fill('nothing')
  await page.getByRole('button', { name: 'Search subfolders and zips too' }).press('Enter')
  const box = page.getByRole('checkbox', { name: 'Also in subfolders and zips' })
  await expect(box).toBeChecked()
  await expect(box).toBeFocused()
  await expect(page.getByRole('region', { name: 'Search results' })).toBeVisible()
})

test('advises another program for a file that is too large, but not for a dangerous one', async ({ page }) => {
  const program = new Uint8Array(31 * 1024 * 1024)
  program.set([0x4d, 0x5a, 0x90])
  await openFiles(page, testFile('large.xlsx', ' '.repeat(program.length)))
  await expect(page.getByText('This file is too large to show here. Download it to open it in another program.')).toBeVisible()
  // A test can't hand over both at once, because that is more than 50 MB.
  await openFiles(page, testFile('program.xlsx', program))
  await page.getByRole('button', { name: 'program.xlsx', exact: true }).click()
  await expect(page.getByText('Dangerous.')).toBeVisible()
  await expect(page.getByText('This file is too large to show here.', { exact: true })).toBeVisible()
})

test('mentions dropping files only when there is a mouse', async ({ page, browser, browserName, baseURL }) => {
  const emptyFolder = async (target: Page) => {
    await openFiles(target, testFile('a.txt', 'a'), testFile('b.txt', 'b'))
    await target.getByRole('button', { name: 'New folder' }).click()
    await target.getByRole('textbox', { name: 'Name' }).fill('New')
    await target.keyboard.press('Enter')
    await target.getByRole('button', { name: 'New', exact: true }).click()
    await expect(target.getByText('This folder is empty.')).toBeVisible()
    return { drop: target.getByText('Drop files here to add them.'), touch: target.getByText('Use “Add files”') }
  }
  const withMouse = await emptyFolder(page)
  await expect(withMouse.drop).toBeVisible()
  await expect(withMouse.touch).toBeHidden()

  // Only Chromium can act as a phone.
  if (browserName !== 'chromium') return
  const context = await browser.newContext({ baseURL, isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } })
  const phone = await context.newPage()
  await phone.goto('./')
  const withFinger = await emptyFolder(phone)
  await expect(withFinger.touch).toBeVisible()
  await expect(withFinger.drop).toBeHidden()
  await context.close()
})
