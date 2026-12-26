import { readFile } from 'node:fs/promises'
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'

const text = (page: Page) => page.locator('.editor .cm-content')
const characterSet = (page: Page) => page.getByLabel('Character set')
const RUSSIAN = new Uint8Array([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2])

test.beforeEach(({ page }) => page.goto('./'))

for (const name of ['README', 'party.ics', 'jane.vcf', 'notes.unknown']) {
  test(`shows the text in ${name}`, async ({ page }) => {
    await openFiles(page, testFile(name, 'BEGIN: hello'))
    await expect(text(page)).toHaveContents('BEGIN: hello')
    await expect(characterSet(page)).toHaveCount(0)
  })
}

test('shows a program as text or bytes only after a click', async ({ page }) => {
  await openFiles(page, testFile('tool.bin', new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0])))
  await expect(page.getByText('There is no preview for this kind of file.')).toBeVisible()
  await expect(text(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Show bytes' }).click()
  await expect(page.getByLabel('Contents of tool.bin')).toHaveText('000000  4d 5a 90 00 03 00 00 00  MZ......')
  await page.getByRole('button', { name: 'Close file' }).click()

  await page.locator('[data-row]').getByRole('button', { name: /tool\.bin/ }).first().click()
  await page.getByRole('button', { name: 'Show as text' }).click()
  await expect(text(page)).toHaveAttribute('aria-readonly', 'true')
  await expect(page.getByText('This isn’t a text file, so you can only view it.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Edit as UTF-8' })).toHaveCount(0)
})

test('reads an older file in the chosen character set, and saves it as UTF-8 after a question', async ({ page }) => {
  await openFiles(page, testFile('letter.txt', RUSSIAN))
  await expect(characterSet(page)).toHaveValue('windows-1252')
  await characterSet(page).focus()
  await characterSet(page).selectOption('windows-1251')
  await expect(text(page)).toHaveContents('Привет')
  await expect(characterSet(page)).toBeFocused()
  const { violations } = await new AxeBuilder({ page }).analyze()
  expect(violations.map(({ id }) => id)).toEqual([])

  const edit = page.getByRole('button', { name: 'Edit as UTF-8' })
  const question = page.getByRole('dialog', { name: 'Edit letter.txt as UTF-8?' })
  await edit.click()
  await expect(question).toContainText('from windows-1251 to UTF-8')
  await question.getByRole('button', { name: 'Cancel' }).click()
  await expect(text(page)).toHaveAttribute('aria-readonly', 'true')
  await edit.click()
  await question.getByRole('button', { name: 'Edit as UTF-8' }).click()
  await expect(characterSet(page)).toHaveCount(0)
  await text(page).press('Control+End')
  await text(page).pressSequentially('!')
  await page.locator('.editor').getByRole('button', { name: 'Save' }).click()
  await expect(page.locator('.editor').getByText('Not saved yet')).toHaveCount(0)

  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download', exact: true }).last().click()
  expect(await readFile(await (await download).path(), 'utf8')).toBe('Привет!')
})

test('reads a table in the chosen character set', async ({ page }) => {
  await openFiles(page, testFile('names.csv', new Uint8Array([...RUSSIAN, 0x2c, 0x61, 0x0a, 0x62, 0x2c, 0x63])))
  await characterSet(page).selectOption('windows-1251')
  await expect(page.getByRole('cell', { name: 'Привет' }).or(page.getByRole('columnheader', { name: 'Привет' }))).toBeVisible()
})
