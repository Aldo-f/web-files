import type { Page } from '@playwright/test'
import { expect, makeTar, openFiles, test, testFile } from './fixtures'

test.beforeEach(async ({ page }) => {
  await page.goto('./')
})

async function downloadSuspicious(page: Page, count: number) {
  const programs = Array.from({ length: count }, (_, index): [string, string] => [`photo${index + 1}.jpg.exe`, 'x'])
  await openFiles(page, testFile('box.tar', makeTar(programs)))
  await expect(page.getByRole('button', { name: 'photo1.jpg.exe', exact: true })).toBeVisible()
  await page.getByRole('checkbox', { name: 'Select all' }).check()
  await page.getByRole('button', { name: 'Download as zip' }).click()
  return page.getByRole('alertdialog', { name: `${count} suspicious files` })
}

test('a dangerous question reads its text and short list, and starts on Cancel', async ({ page }) => {
  const dialog = await downloadSuspicious(page, 2)
  await expect(dialog).toHaveAccessibleDescription(/^This is a quick check of names.*photo1\.jpg\.exe.*photo2\.jpg\.exe/)
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
})

test('a question with a long list reads only its text', async ({ page }) => {
  const dialog = await downloadSuspicious(page, 6)
  await expect(dialog).toHaveAccessibleDescription('This is a quick check of names and file types, not a virus scan.')
})

test('an ordinary dialog stays one, and combining files reads its help', async ({ page }) => {
  await openFiles(page, testFile('a.png', 'a'), testFile('b.png', 'b'))
  await page.getByRole('checkbox', { name: 'Select all' }).check()
  await page.getByRole('button', { name: 'Create PDF' }).click()
  const combine = page.getByRole('dialog', { name: 'Create PDF' })
  await expect(combine).toHaveAccessibleDescription('The files are put after each other in this order. The originals stay.')
  await combine.getByRole('button', { name: 'Cancel' }).click()

  await page.getByRole('button', { name: 'Create zip' }).click()
  await expect(page.getByRole('dialog')).toHaveAccessibleDescription('')
})
