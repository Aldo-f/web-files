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
