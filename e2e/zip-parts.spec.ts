import { randomBytes } from 'node:crypto'
import { expect, openFiles, test, testFile } from './fixtures'

const MB = 1_000_000
const noise = (megabytes: number) => new Uint8Array(randomBytes(megabytes * MB))

test('a zip is split into parts, and a large file into pieces that can be joined', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('a.jpg', noise(0.7)), testFile('b.jpg', noise(0.7)), testFile('film.mp4', noise(1.5)))
  for (const name of ['a.jpg', 'b.jpg', 'film.mp4']) await page.getByRole('checkbox', { name: `Select ${name}` }).check()
  await page.getByRole('button', { name: 'Create zip' }).click()
  const dialog = page.getByRole('dialog', { name: 'Create zip' })
  const create = dialog.getByRole('button', { name: 'Create zip' })
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Photos')
  await dialog.getByRole('combobox', { name: 'Parts of at most' }).selectOption('Other')
  await expect(create).toBeDisabled()
  await dialog.getByRole('spinbutton', { name: 'Size in MB' }).fill('2')
  await expect(create).toBeEnabled()
  await expect(dialog.getByRole('listitem')).toHaveCount(0)
  await dialog.getByRole('checkbox', { name: 'For mail' }).check()
  await expect(dialog.getByRole('listitem')).toHaveText('film.mp4')
  await create.click()

  await expect(page.getByText('Created 1 zip. Cut into pieces: film.mp4.')).toBeVisible()
  await expect(page.getByRole('checkbox', { name: 'Select Photos.zip' })).toBeVisible()
  // Everything that was made is selected, and nothing else.
  for (const name of ['a.jpg', 'b.jpg', 'film.mp4']) await expect(page.getByRole('checkbox', { name: `Select ${name}`, exact: true })).not.toBeChecked()
  await expect(page.getByRole('checkbox', { name: 'Select film.mp4.001' })).toBeChecked()
  await page.getByRole('checkbox', { name: 'Select Photos.zip' }).uncheck()
  await page.getByRole('button', { name: 'Join pieces' }).click()
  await expect(page.getByText('Joined the pieces into film (2).mp4.')).toBeVisible()
})
