import { expect, openFiles, test, testFile } from './fixtures'

for (const modifier of ['Control', 'Meta']) {
  test(`${modifier} with S and F saves and finds in the text editor`, async ({ page }) => {
    await page.goto('./')
    await openFiles(page, testFile('notes.txt', 'old'))
    await page.getByRole('button', { name: 'notes.txt', exact: true }).click()
    const editor = page.getByRole('textbox', { name: 'Contents of notes.txt' })
    await editor.fill('new')
    await page.keyboard.press(`${modifier}+s`)
    await expect(page.getByText('Saved notes.txt in the working copy.')).toBeVisible()
    await editor.focus()
    await page.keyboard.press(`${modifier}+f`)
    await expect(page.getByRole('textbox', { name: 'Find' })).toBeFocused()
  })
}

const KEYBOARDS = {
  Russian: { s: 'ы', f: 'а', a: 'ф', z: 'я', y: 'н' },
  Greek: { s: 'σ', f: 'φ', a: 'α', z: 'ζ', y: 'υ' },
  Arabic: { s: 'س', f: 'ب', a: 'ش', z: 'ئ', y: 'غ' },
}

for (const [language, letters] of Object.entries(KEYBOARDS)) {
  test(`saves, finds, selects all and undoes with a ${language} keyboard`, async ({ page }) => {
    /** As a browser reports it on that keyboard. Returns whether the browser would do its own thing. */
    const press = (target: string, letter: keyof typeof letters) =>
      page.locator(target).evaluate(
        (element, [key, code]) =>
          element.dispatchEvent(new KeyboardEvent('keydown', { key, code, ctrlKey: true, bubbles: true, composed: true, cancelable: true })),
        [letters[letter], `Key${letter.toUpperCase()}`],
      )
    await page.goto('./')
    await openFiles(page, testFile('notes.txt', 'old'), testFile('other.txt', 'old'))
    await expect(page.locator('[data-entry]')).toHaveCount(2)
    expect(await press('[data-entry] >> nth=0', 'a')).toBe(false)
    await expect(page.getByText('2 selected')).toBeVisible()

    await page.getByRole('button', { name: 'notes.txt', exact: true }).click()
    const editor = page.getByRole('textbox', { name: 'Contents of notes.txt' })
    await editor.fill('new')
    expect(await press('.editor .cm-content', 'z')).toBe(false)
    await expect(editor).toHaveContents('old')
    expect(await press('.editor .cm-content', 'y')).toBe(false)
    await expect(editor).toHaveContents('new')
    expect(await press('.editor .cm-content', 's')).toBe(false)
    await expect(page.getByText('Saved notes.txt in the working copy.')).toBeVisible()
    expect(await press('.editor .cm-content', 'f')).toBe(false)
    await expect(page.getByRole('textbox', { name: 'Find' })).toBeFocused()
  })
}
