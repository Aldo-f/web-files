import { readFile } from 'node:fs/promises'
import SevenZip from '7z-wasm'
import { expect, openFiles, test, testFile } from './fixtures'

/** What 7-Zip itself says when it tests the zip with this password. */
async function testWith7Zip(zip: Uint8Array, password: string): Promise<number> {
  const { FS, callMain } = await SevenZip({ print: () => {}, printErr: () => {} })
  FS.writeFile('made.zip', zip)
  return callMain(['t', `-p${password}`, 'made.zip']) as unknown as number
}

test('a new zip gets a password, in 7-Zip and in this app', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('a.txt', 'secret'), testFile('b.txt', 'b'))
  await page.getByRole('checkbox', { name: 'Select a.txt' }).check()
  await page.getByRole('button', { name: 'Create zip' }).click()
  const dialog = page.getByRole('dialog', { name: 'Create zip' })
  const create = dialog.getByRole('button', { name: 'Create zip' })
  await expect(create).toBeEnabled()

  await dialog.getByRole('checkbox', { name: 'Protect with a password' }).check()
  const password = dialog.getByRole('textbox', { name: 'Password' })
  await expect(password).toBeFocused()
  await expect(password).toHaveAttribute('type', 'text')
  await expect(password).toHaveCSS('-webkit-text-security', 'disc')
  await expect(password).toHaveAccessibleDescription(/still see the file names.*write it down.*Windows File Explorer can’t open/)
  await expect(create).toBeDisabled()
  await password.press('Enter')
  await expect(dialog).toBeVisible()
  await password.fill('Code 1')
  await dialog.getByRole('button', { name: 'Show password' }).click()
  await expect(password).toHaveCSS('-webkit-text-security', 'none')
  await password.press('Enter')
  await expect(page.getByText('Created a.zip. Windows File Explorer can’t open it.')).toBeVisible()

  await page.getByRole('checkbox', { name: 'Select a.txt' }).uncheck()
  await page.getByRole('checkbox', { name: 'Select a.zip' }).check()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download', exact: true }).click()
  const zip = await readFile(await (await download).path())
  expect(await testWith7Zip(zip, 'Code 1')).toBe(0)
  expect(await testWith7Zip(zip, 'wrong')).not.toBe(0)

  await page.getByRole('button', { name: 'a.zip Not downloaded' }).click()
  await expect(page.locator('.above')).toContainText('This zip has a password. It is kept when you save.')
  await page.getByRole('button', { name: 'a.txt', exact: true }).click()
  const typed = page.getByRole('dialog').getByRole('textbox', { name: 'Password' })
  await typed.fill('wrong')
  await typed.press('Enter')
  await expect(page.getByText('This password is wrong.')).toBeVisible()
  await typed.fill('Code 1')
  await typed.press('Enter')
  await expect(page.getByRole('textbox', { name: 'Contents of a.txt' })).toHaveValue('secret')

  await page.getByRole('checkbox', { name: 'Select a.txt' }).check()
  await page.getByRole('button', { name: 'Create zip' }).click()
  await expect(dialog.getByRole('checkbox', { name: 'Protect with a password' })).toBeChecked()
  await expect(password).toHaveValue('Code 1')
  await expect(password).toHaveCSS('-webkit-text-security', 'disc')
})
