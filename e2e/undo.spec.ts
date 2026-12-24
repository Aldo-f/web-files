import { expect, openFiles, test, testFile } from './fixtures'

test.beforeEach(async ({ page }) => {
  await page.clock.install()
  await page.goto('./')
  await openFiles(page, testFile('a.txt', 'a'), testFile('b.txt', 'b'))
  await page.getByRole('button', { name: 'a.txt', exact: true }).focus()
  await page.keyboard.press('Delete')
  await expect(page.getByText('Deleted a.txt.')).toBeVisible()
})

test('Undo stays without a time limit, and other messages still go away', async ({ page }) => {
  await page.clock.fastForward('10:00')
  await page.getByRole('button', { name: 'Undo' }).click()
  const restored = page.getByText('Restored a.txt.')
  await expect(restored).toBeVisible()
  await page.clock.fastForward('00:06')
  await expect(restored).toBeHidden()
})

test('Ctrl+Z in the list brings the file back', async ({ page }) => {
  await expect(page.getByRole('button', { name: 'b.txt', exact: true })).toBeFocused()
  await page.keyboard.press('Control+z')
  await expect(page.getByRole('button', { name: 'a.txt', exact: true })).toBeVisible()
})

test('Undo goes away with its working copy', async ({ page }) => {
  await page.getByRole('button', { name: 'Remove Opened files from this list' }).click()
  await expect(page.getByRole('button', { name: 'Undo' })).toBeHidden()
})
