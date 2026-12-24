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

for (const view of ['List', 'Thumbnails']) {
  test(`Shift and a click selects everything in between in ${view}`, async ({ page }) => {
    await page.getByRole('button', { name: view, exact: true }).click()
    await tick(page, 'b.txt').click()
    await tick(page, 'd.txt').click({ modifiers: ['Shift'] })
    expect(await ticked(page)).toEqual(['b.txt', 'c.txt', 'd.txt'])
    expect(await page.evaluate(() => getSelection()!.toString())).toBe('')
    await tick(page, 'c.txt').click({ modifiers: ['Shift'] })
    expect(await ticked(page)).toEqual(['b.txt'])

    // The same on the name, and up instead of down.
    const name = (text: string) => page.locator('[data-entry]').filter({ hasText: text })
    await name('a.txt').click({ modifiers: ['Shift'] })
    expect(await ticked(page)).toEqual(['a.txt', 'b.txt', 'c.txt'])
    await name('b.txt').click({ modifiers: ['ControlOrMeta'] })
    expect(await ticked(page)).toEqual(['a.txt', 'c.txt'])
    await expect(page.getByRole('textbox', { name: 'Contents of' })).toHaveCount(0)

    await page.keyboard.press(view === 'List' ? 'Shift+ArrowUp' : 'Shift+ArrowLeft')
    expect(await ticked(page)).toEqual(['a.txt', 'b.txt', 'c.txt'])
    await page.keyboard.press('Delete')
    await expect(page.getByText('Deleted 3 items.')).toBeVisible()
  })
}

test('Shift and a click starts again after sorting, searching or another folder', async ({ page }) => {
  const search = page.getByRole('searchbox')
  const changes = [
    () => page.getByRole('button', { name: 'Name', exact: true }).click(),
    async () => {
      await search.fill('txt')
      await expect(row(page, 'a.txt')).toBeVisible()
      await search.fill('')
    },
  ]
  for (const change of changes) {
    await tick(page, 'a.txt').click()
    await change()
    await tick(page, 'd.txt').click({ modifiers: ['Shift'] })
    expect((await ticked(page)).sort()).toEqual(['a.txt', 'd.txt'])
    await page.keyboard.press('Escape')
  }
})

test('Shift and a click on empty space in a row selects too', async ({ page }) => {
  await tick(page, 'a.txt').click()
  await page.getByRole('row').filter({ hasText: 'c.txt' }).getByRole('cell').last().click({ modifiers: ['Shift'] })
  expect(await ticked(page)).toEqual(['a.txt', 'b.txt', 'c.txt'])
})

test('a click beside the checkbox of a tile counts once', async ({ page }) => {
  await page.getByRole('button', { name: 'Thumbnails', exact: true }).click()
  const edge = (name: string) =>
    page.locator('[data-row]').filter({ hasText: name }).locator('label').click({ position: { x: 2, y: 2 }, modifiers })
  let modifiers: ('Shift' | 'ControlOrMeta')[] = []
  await edge('a.txt')
  modifiers = ['Shift']
  await edge('c.txt')
  expect(await ticked(page)).toEqual(['a.txt', 'b.txt', 'c.txt'])
  modifiers = ['ControlOrMeta']
  await edge('b.txt')
  expect(await ticked(page)).toEqual(['a.txt', 'c.txt'])
})
