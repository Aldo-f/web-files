import type { Page } from '@playwright/test'
import { expect, makeTar, openFiles, test, testFile } from './fixtures'

const WARNING = /^Dangerous: A program that pretends to be/

async function openBox(page: Page) {
  await page.goto('./')
  const files: [string, string][] = [['Folder/deep.txt', 'a'], ['invoice.pdf.exe', 'b'], ['plain.txt', 'c']]
  await openFiles(page, testFile('box.tar', makeTar(files)))
  await expect(page.getByRole('heading', { name: 'box.tar', exact: true })).toBeAttached()
}

test('the arrow keys give the warning and the type of each item in the list', async ({ page }) => {
  await openBox(page)
  const table = page.getByRole('table', { name: 'box.tar' })
  await page.getByRole('button', { name: 'Name', exact: true }).click()

  const folder = table.getByRole('button', { name: 'Folder', exact: true })
  await folder.focus()
  await expect(folder).toHaveAccessibleDescription('Folder')
  await page.keyboard.press('ArrowDown')
  const program = table.getByRole('button', { name: 'invoice.pdf.exe', exact: true })
  await expect(program).toBeFocused()
  await expect(program).toHaveAccessibleDescription(WARNING)
  await page.keyboard.press('ArrowDown')
  const plain = table.getByRole('button', { name: 'plain.txt', exact: true })
  await expect(plain).toBeFocused()
  await expect(plain).toHaveAccessibleDescription('1 B')
})

test('the grid gives the same', async ({ page }) => {
  await openBox(page)
  await page.getByRole('button', { name: 'Thumbnails' }).click()
  const grid = page.getByRole('list', { name: 'box.tar' })
  await expect(grid.getByRole('button', { name: 'Folder Folder', exact: true })).toBeVisible()
  await expect(grid.getByRole('button', { name: /^invoice\.pdf\.exe/ })).toHaveAccessibleDescription(WARNING)
})

test('the heading and the list follow the folder that is open', async ({ page }) => {
  await openBox(page)
  await page.getByRole('button', { name: 'Folder', exact: true }).click()
  await expect(page.getByRole('main').getByRole('heading', { name: 'Folder', level: 2 })).toBeAttached()
  await expect(page.getByRole('table', { name: 'Folder' })).toBeVisible()
})

const REPORT = 'Report 2026 school year final version of the document'
const LONG = [`${REPORT} v2.docx`, `${REPORT} v3.pdf`, `${'W'.repeat(40)}.DOCX`]

/** The part of the name that is on screen at the end, cut off to the letters that can be seen. */
const seenEnding = (page: Page, name: string) =>
  page.locator('[data-entry]').filter({ hasText: name }).locator('.label').evaluate((label) => {
    const text = document.createTreeWalker(label.querySelector('.ending')!, NodeFilter.SHOW_TEXT)
    const box = label.getBoundingClientRect()
    let seen = ''
    while (text.nextNode()) {
      for (let place = 0; place < text.currentNode.textContent!.length; place++) {
        const range = document.createRange()
        range.setStart(text.currentNode, place)
        range.setEnd(text.currentNode, place + 1)
        const letter = range.getBoundingClientRect()
        const isInside =
          letter.left >= box.left - 1 && letter.right <= Math.min(box.right, innerWidth) + 1 &&
          letter.top >= box.top - 4 && letter.bottom <= box.bottom + 4
        if (isInside) seen += range.toString()
      }
    }
    return seen
  })

for (const width of [320, 1280]) {
  for (const view of ['List', 'Thumbnails']) {
    test(`a long name keeps its ending in ${view} at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await page.goto('./')
      await openFiles(page, ...LONG.map((name) => testFile(name, 'text')), testFile('short name.txt', 'text'))
      await page.getByRole('button', { name: view, exact: true }).click()

      expect(await seenEnding(page, LONG[0]!)).toMatch(/v2\.docx$/)
      expect(await seenEnding(page, LONG[1]!)).toMatch(/v3\.pdf$/)
      expect(await seenEnding(page, LONG[2]!)).toMatch(/\.DOCX$/)
      const button = page.locator('[data-entry]').filter({ hasText: LONG[0] })
      await expect(button).toHaveAccessibleName(view === 'List' ? LONG[0]! : `${LONG[0]} 4 B`)
      await expect(button).toHaveAttribute('title', LONG[0]!)
    })
  }
}

test('a name that fits in a tile shows no second ending', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('holiday in Ghent.jpg.txt', 'text'))
  await page.getByRole('button', { name: 'Thumbnails', exact: true }).click()
  expect(await seenEnding(page, 'holiday')).toBe('')
})

test('a changed file keeps its ending next to the mark', async ({ page }) => {
  const name = `${REPORT} v2.txt`
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto('./')
  await openFiles(page, testFile(name, 'text'), testFile('b.txt', 'text'))
  await page.locator('[data-entry]').filter({ hasText: name }).click()
  await page.getByRole('textbox', { name: 'Contents of' }).fill('new')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('button', { name: 'Back to Opened files' }).click()
  await expect(page.locator('.list .edited')).toBeVisible()
  // The mark is longer in German.
  await page.locator('.edited').evaluate((mark) => (mark.textContent = 'Nicht heruntergeladen'))
  expect(await seenEnding(page, name)).toMatch(/v2\.txt$/)
})
