import AxeBuilder from '@axe-core/playwright'
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import type { Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'

const names = (page: Page) => page.locator('[data-entry]').evaluateAll((rows) => rows.map((row) => (row as HTMLElement).title))

/** A zip with a folder and files of 100 bytes. */
async function openBox(page: Page) {
  const writer = new ZipWriter(new BlobWriter())
  for (const name of ['b.pdf', 'a.txt', 'c.jpg', 'a.pdf', 'README', 'Work/d.txt']) await writer.add(name, new TextReader('x'.repeat(100)))
  await page.goto('./')
  await openFiles(page, testFile('box.zip', new Uint8Array(await (await writer.close()).arrayBuffer())))
  await expect(page.locator('[data-entry]')).toHaveCount(6)
}

const UP = ['Work', 'README', 'c.jpg', 'a.pdf', 'b.pdf', 'a.txt']
const DOWN = ['Work', 'a.txt', 'a.pdf', 'b.pdf', 'c.jpg', 'README']

test('sorts by type in the list and in thumbnails, and remembers it', async ({ page }) => {
  await openBox(page)
  const header = page.getByRole('columnheader', { name: 'Type' })
  await header.getByRole('button').click()
  await expect.poll(() => names(page)).toEqual(UP)
  await expect(header).toHaveAttribute('aria-sort', 'ascending')
  await expect(page.getByRole('row', { name: /b\.pdf/ }).getByRole('cell', { name: 'PDF', exact: true })).toBeVisible()
  await expect(page.getByRole('row', { name: /Work/ }).getByRole('cell', { name: 'Folder', exact: true }).first()).toBeVisible()
  const { violations } = await new AxeBuilder({ page }).analyze()
  expect(violations.map(({ id }) => id)).toEqual([])
  await header.getByRole('button').click()
  await expect.poll(() => names(page)).toEqual(DOWN)

  await openBox(page)
  await expect.poll(() => names(page)).toEqual(DOWN)
  await page.getByRole('button', { name: 'Thumbnails', exact: true }).click()
  const button = page.getByRole('group', { name: 'Sort by' }).getByRole('button', { name: 'Type' })
  await expect(button).toHaveAttribute('aria-pressed', 'true')
  await button.click()
  await expect.poll(() => names(page)).toEqual(UP)
})

test('has a type at every width', async ({ page }) => {
  await openBox(page)
  const row = page.getByRole('row', { name: /b\.pdf/ })
  for (const width of [1280, 1000, 900, 700, 390]) {
    await page.setViewportSize({ width, height: 700 })
    const shown = await row.getByText('PDF', { exact: true }).evaluateAll((labels) => labels.filter((label) => label.getClientRects().length).length)
    expect(shown, `${width} px`).toBe(1)
    expect((await row.locator('td.name').boundingBox())!.width, `${width} px`).toBeGreaterThan(190)
  }
})

test('shows the size of the list and of the selection', async ({ page }) => {
  await openBox(page)
  await expect(page.getByText('5 files (500 B), 1 folder')).toBeVisible()
  const bar = page.getByRole('group', { name: 'Actions for the selection' })
  const calculate = bar.getByRole('button', { name: 'Calculate' })
  await page.getByRole('checkbox', { name: 'Select a.txt' }).check()
  await page.getByRole('checkbox', { name: 'Select b.pdf' }).check()
  await expect(bar).toContainText('2 selected, 200 B')
  await expect(calculate).toHaveCount(0)
  await page.getByRole('checkbox', { name: 'Select Work' }).check()
  await expect(bar).toContainText('3 selected, 200 B without folders')
  for (const width of [900, 700, 500, 1280]) {
    await page.setViewportSize({ width, height: 700 })
    await expect(calculate, `${width} px`).toBeVisible()
  }
  await calculate.click()
  await expect(bar).toContainText('3 selected, 300 B')
  await expect(calculate).toHaveCount(0)
})
