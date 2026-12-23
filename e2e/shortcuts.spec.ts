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

const KEYBOARDS = {
  Russian: { s: 'ы', f: 'а', a: 'ф' },
  Greek: { s: 'σ', f: 'φ', a: 'α' },
  Arabic: { s: 'س', f: 'ب', a: 'ش' },
}

for (const [language, letters] of Object.entries(KEYBOARDS)) {
  test(`saves, finds and selects all with a ${language} keyboard`, async ({ page }) => {
    /** As a browser reports it on that keyboard. Returns whether the browser would do its own thing. */
    const press = (target: string, letter: keyof typeof letters) =>
      page.locator(target).evaluate(
        (element, [key, code]) =>
          element.dispatchEvent(new KeyboardEvent('keydown', { key, code, ctrlKey: true, bubbles: true, cancelable: true })),
        [letters[letter], `Key${letter.toUpperCase()}`],
      )
    await page.goto('./')
    await openFiles(page, testFile('notes.txt', 'old'), testFile('other.txt', 'old'))
    await expect(page.locator('[data-entry]')).toHaveCount(2)
    expect(await press('[data-entry] >> nth=0', 'a')).toBe(false)
    await expect(page.getByText('2 selected')).toBeVisible()

    await page.getByRole('button', { name: 'notes.txt', exact: true }).click()
    await page.getByRole('textbox', { name: 'Contents of notes.txt' }).fill('new')
    expect(await press('section textarea', 's')).toBe(false)
    await expect(page.getByText('Saved notes.txt.')).toBeVisible()
    expect(await press('section textarea', 'f')).toBe(false)
    await expect(page.getByRole('textbox', { name: 'Find' })).toBeFocused()
  })
}
