import { expect, openFiles, test, testFile } from './fixtures'

for (const modifier of ['Control', 'Meta']) {
  test(`${modifier} with S and F saves and finds in the text editor`, async ({ page }) => {
    await page.goto('./')
    await openFiles(page, testFile('notes.txt', 'old'))
    await page.getByRole('button', { name: 'notes.txt', exact: true }).click()
    const editor = page.getByRole('textbox', { name: 'Contents of notes.txt' })
    await editor.fill('new')
    await page.keyboard.press(`${modifier}+s`)
    await expect(page.getByText('Saved notes.txt.')).toBeVisible()
    await editor.focus()
    await page.keyboard.press(`${modifier}+f`)
    await expect(page.getByRole('textbox', { name: 'Find' })).toBeFocused()
  })
}
