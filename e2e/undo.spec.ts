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
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click()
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

test('the button takes back one action after the other, and says which', async ({ page }) => {
  const undo = page.locator('.path').getByRole('button', { name: 'Undo', exact: true })
  await page.getByRole('button', { name: 'b.txt', exact: true }).focus()
  await page.keyboard.press('F2')
  await page.getByRole('dialog').getByRole('textbox').fill('new.txt')
  await page.keyboard.press('Enter')
  await expect(undo).toHaveAccessibleDescription('Undo rename of b.txt (Ctrl+Z)')
  await undo.click()
  await expect(page.getByText('Undone: renamed b.txt.')).toBeVisible()
  await expect(undo).toHaveAccessibleDescription('Undo delete of a.txt (Ctrl+Z)')
  await undo.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: 'a.txt', exact: true })).toBeVisible()
  await expect(undo).toBeDisabled()
  // The button can't keep the focus now.
  await expect(page.locator('body')).not.toBeFocused()
})

test('Ctrl+Z in a text field only undoes typing', async ({ page }) => {
  await page.getByRole('button', { name: 'b.txt', exact: true }).click()
  const editor = page.getByRole('textbox', { name: 'Contents of' })
  await editor.click()
  await page.keyboard.type('x')
  await page.keyboard.press('Control+z')
  await expect(editor).toHaveContents('b')
  await page.keyboard.press('Control+z')
  await page.getByRole('searchbox').click()
  await page.keyboard.press('Control+z')
  await expect(page.locator('[data-entry]')).toHaveCount(1)
  // Anywhere else it works, also outside the list.
  await page.getByRole('button', { name: 'Refresh' }).focus()
  await page.keyboard.press('Control+z')
  await expect(page.locator('[data-entry]')).toHaveCount(2)
})
