import { type Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'

const row = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const tick = (page: Page, name: string) => page.getByRole('checkbox', { name: `Select ${name}` })

test.beforeEach(async ({ page }) => {
  await page.goto('./')
  await openFiles(page, ...['a.txt', 'b.txt', 'c.txt', 'd.txt'].map((name) => testFile(name, 'text')))
  await page.getByRole('button', { name: 'Name', exact: true }).click()
})

test('Delete and F2 leave ticked files alone when another file is focused', async ({ page }) => {
  await tick(page, 'a.txt').check()
  await row(page, 'c.txt').focus()
  await page.keyboard.press('F2')
  await expect(page.getByRole('dialog').getByRole('textbox')).toHaveValue('c.txt')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeHidden()
  await page.keyboard.press('Delete')
  await expect(page.getByText('Deleted c.txt.')).toBeVisible()
  await expect(row(page, 'c.txt')).toHaveCount(0)
  await expect(tick(page, 'a.txt')).toBeChecked()
})

test('Delete on a ticked file handles all ticked files', async ({ page }) => {
  await tick(page, 'a.txt').check()
  await tick(page, 'b.txt').check()
  await row(page, 'a.txt').focus()
  await page.keyboard.press('Delete')
  await expect(page.getByText('Deleted 2 items.')).toBeVisible()
  await expect(row(page, 'c.txt')).toBeVisible()
})

const ticked = (page: Page) =>
  page.locator('[data-row]').evaluateAll((rows) =>
    rows.filter((item) => item.querySelector('input')!.checked).map((item) => item.querySelector('.label')!.textContent),
  )

for (const view of ['List', 'Thumbnails']) {
  test(`Shift makes a selection larger and smaller in ${view}`, async ({ page }) => {
    await page.getByRole('button', { name: view, exact: true }).click()
    const [more, less] = view === 'List' ? ['Shift+ArrowDown', 'Shift+ArrowUp'] : ['Shift+ArrowRight', 'Shift+ArrowLeft']
    await page.locator('[data-entry]').filter({ hasText: 'b.txt' }).focus()
    await page.keyboard.press(more!)
    await page.keyboard.press(more!)
    expect(await ticked(page)).toEqual(['b.txt', 'c.txt', 'd.txt'])
    await page.keyboard.press(less!)
    expect(await ticked(page)).toEqual(['b.txt', 'c.txt'])

    // Back past the start, to the other side.
    await page.keyboard.press('Shift+Home')
    expect(await ticked(page)).toEqual(['a.txt', 'b.txt'])
    await page.keyboard.press('Shift+End')
    expect(await ticked(page)).toEqual(['b.txt', 'c.txt', 'd.txt'])
  })
}

test('Shift keeps what was ticked before, and starts again after a move', async ({ page }) => {
  await tick(page, 'a.txt').check()
  await row(page, 'c.txt').focus()
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Shift+ArrowUp')
  expect(await ticked(page)).toEqual(['a.txt', 'c.txt'])
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Shift+ArrowUp')
  await page.keyboard.press('Shift+ArrowUp')
  expect(await ticked(page)).toEqual(['a.txt', 'b.txt', 'c.txt'])
})
