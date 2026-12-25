import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { chooseAction, expect, openFiles, test, testFile } from './fixtures'

const names = (page: Page) => page.locator('[data-entry]').evaluateAll((items) => items.map((item) => item.getAttribute('title')))
const preview = (page: Page) => page.locator('.preview .new').evaluateAll((items) => items.map((item) => item.firstElementChild!.textContent))
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Rename 3 items' })

test.beforeEach(async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('IMG_1.jpg.txt', '1'), testFile('IMG_2.txt', '2'), testFile('IMG_3.md', '3'), testFile('other.txt', 'o'))
  await page.getByRole('button', { name: 'Name', exact: true }).click()
  for (const name of ['IMG_1', 'IMG_2', 'IMG_3']) await page.locator('[data-row]').filter({ hasText: name }).getByRole('checkbox').check()
})

test('gives files a name and a number, exactly as shown', async ({ page }) => {
  await chooseAction(page, 'Rename')
  const rename = dialog(page).getByRole('button', { name: 'Rename' })
  await expect(dialog(page).getByRole('textbox', { name: 'Name' })).toBeFocused()
  await expect(rename).toBeDisabled()
  await page.keyboard.type('Holiday')
  await dialog(page).getByRole('spinbutton', { name: 'Start at' }).fill('9')
  expect(await preview(page)).toEqual(['Holiday 09.txt', 'Holiday 10.txt', 'Holiday 11.md'])
  const { violations } = await new AxeBuilder({ page }).include('dialog').analyze()
  expect(violations.map(({ id, nodes }) => [id, nodes.map(({ html }) => html)])).toEqual([])
  await page.keyboard.press('Enter')
  await expect(page.getByText('Renamed 3 items.')).toBeVisible()
  expect(await names(page)).toEqual(['Holiday 09.txt', 'Holiday 10.txt', 'Holiday 11.md', 'other.txt'])
})

test('replaces text, and waits until every name can be used', async ({ page }) => {
  await page.locator('[data-entry]').first().focus()
  await page.keyboard.press('F2')
  await dialog(page).getByRole('radio', { name: 'Replace text' }).check()
  const rename = dialog(page).getByRole('button', { name: 'Rename' })
  await dialog(page).getByRole('textbox', { name: 'Find' }).fill('IMG_2')
  await dialog(page).getByRole('textbox', { name: 'Replace with' }).fill('other')
  await expect(dialog(page).getByText('This name is already used here.')).toHaveCount(1)
  await expect(dialog(page).getByText('1 name can’t be used.')).toBeVisible()
  await expect(rename).toBeDisabled()
  await dialog(page).getByRole('textbox', { name: 'Find' }).fill('IMG_')
  await dialog(page).getByRole('textbox', { name: 'Replace with' }).fill('')
  expect(await preview(page)).toEqual(['1.jpg.txt', '2.txt', '3.md'])
  await rename.click()
  await expect(page.getByText('Renamed 3 items.')).toBeVisible()
  expect(await names(page)).toEqual(['1.jpg.txt', '2.txt', '3.md', 'other.txt'])
})

test('Cancel changes nothing, and the focus goes back', async ({ page }) => {
  await page.locator('[data-entry]').nth(1).focus()
  await page.keyboard.press('F2')
  await page.keyboard.type('x')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('[data-entry]').nth(1)).toBeFocused()
  expect(await names(page)).toEqual(['IMG_1.jpg.txt', 'IMG_2.txt', 'IMG_3.md', 'other.txt'])
})
