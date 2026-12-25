import type { Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'

const NAMES = ['doc.pdf', 'report.docx', 'table.xlsx', 'notes.txt', 'setup.exe', 'invoice.pdf.exe', 'song.mp3']
const LABELS = ['PDF', 'DOCX', 'XLSX', 'TXT', 'EXE', 'EXE', 'MP3']
const NO_LABEL = ['budget.2024', 'README', 'thing.torrent']

const labelOf = (page: Page, name: string) => page.locator('[data-entry]', { hasText: name }).locator('.type')

for (const view of ['List', 'Thumbnails']) {
  test(`shows the type of a file in the view ${view}`, async ({ page }) => {
    await page.goto('./')
    await openFiles(page, ...[...NAMES, ...NO_LABEL].map((name) => testFile(name, 'x')))
    await page.getByRole('button', { name: view, exact: true }).click()
    // In a wide list, the type has a column.
    await page.setViewportSize({ width: 820, height: 720 })
    for (const [index, name] of NAMES.entries()) {
      await expect(labelOf(page, name)).toHaveText(LABELS[index]!)
      await expect(labelOf(page, name)).toBeVisible()
      // "XLSX" is the widest one.
      expect(await labelOf(page, name).evaluate((label) => label.scrollWidth <= label.clientWidth)).toBe(true)
    }
    for (const name of NO_LABEL) await expect(labelOf(page, name)).toHaveText('')
    // A screen reader gets the type only as part of the name.
    await expect(page.getByRole('button', { name: /^doc\.pdf( 1 B)?$/ })).toBeVisible()
  })
}

test('keeps the names under each other, and shows the type in search results', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, ...[...NAMES, ...NO_LABEL].map((name) => testFile(name, 'x')))
  const starts = await page.locator('td .label').evaluateAll((labels) => labels.map((label) => label.getBoundingClientRect().left))
  expect(new Set(starts).size).toBe(1)

  await page.getByRole('searchbox').fill('invoice')
  await page.getByRole('checkbox', { name: 'subfolders' }).check()
  await expect(page.getByRole('button', { name: 'invoice.pdf.exe' }).getByText('EXE', { exact: true })).toBeVisible()
})
