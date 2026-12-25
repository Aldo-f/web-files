import AxeBuilder from '@axe-core/playwright'
import { expect, openFiles, test, testFile } from './fixtures'

test('warns when a new name loses or changes the file type', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('answers.txt', 'text'))
  const rename = page.locator('section').getByRole('button', { name: 'Rename', exact: true })
  await rename.click()
  const dialog = page.getByRole('dialog')
  const field = dialog.getByRole('textbox', { name: 'New name' })
  const keep = dialog.getByRole('button', { name: 'Keep .txt' })
  await expect(keep).toHaveCount(0)
  await field.fill('results')
  await expect(dialog.getByRole('status').filter({ hasText: 'Without “.txt” this file may not open.' })).toHaveCount(1)
  const { violations } = await new AxeBuilder({ page }).analyze()
  expect(violations.map(({ id }) => id)).toEqual([])
  await field.press('Tab')
  await expect(keep).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(field).toHaveValue('results.txt')
  await expect(field).toBeFocused()
  await expect(keep).toHaveCount(0)

  // On purpose it takes no extra step.
  await field.fill('results.md')
  await expect(dialog.locator('.note')).toContainText('Changing “.txt” to “.md” doesn’t convert the file.')
  await field.press('Enter')
  await expect(page.getByRole('button', { name: 'results.md', exact: true })).toBeVisible()
})

test('says nothing about the name of a folder', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('a.txt', 'text'))
  await page.getByRole('button', { name: 'New folder' }).click()
  await page.getByRole('dialog').getByRole('textbox').fill('photos.old')
  await page.keyboard.press('Enter')
  const row = page.locator('[data-row]').filter({ hasText: 'photos.old' })
  await row.getByRole('checkbox').check()
  // Now only the folder can be renamed.
  await page.getByRole('button', { name: 'Close file' }).click()
  await page.getByRole('button', { name: 'Rename', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Rename photos.old' })).toBeVisible()
  await page.getByRole('dialog').getByRole('textbox', { name: 'New name' }).fill('photos')
  await expect(page.locator('.note')).toHaveCount(0)
})
