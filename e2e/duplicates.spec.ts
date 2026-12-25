import type { Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Find duplicates' })
const find = (page: Page) => page.getByRole('button', { name: 'Find duplicates' }).click()

test('only shows duplicates among copies of files', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('form.pdf', 'form'), testFile('form (1).pdf', 'form'), testFile('farm.pdf', 'farm'))
  await find(page)
  await expect(dialog(page)).toContainText('1 extra copy takes 4 B.')
  await expect(dialog(page)).toContainText('would free no space')
  await expect(dialog(page).getByText('farm.pdf')).toHaveCount(0)
  await expect(dialog(page).getByRole('checkbox')).toHaveCount(0)
  await expect(dialog(page).getByRole('button', { name: /^Delete/ })).toHaveCount(0)
})

test('says so when there are none', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('a.txt', 'a'), testFile('b.txt', 'b'))
  await find(page)
  await expect(dialog(page)).toContainText('No files with the same contents here.')
})

test.describe('on a disk', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'Only Chrome and Edge can add a folder')

  const listDisk = (page: Page) =>
    page.evaluate(async () => {
      const found: string[] = []
      const visit = async (folder: FileSystemDirectoryHandle, path: string) => {
        for await (const child of folder.values()) {
          if (child.name.startsWith('Deleted files')) continue
          if (child.kind === 'file') found.push(path + child.name)
          else await visit(child as FileSystemDirectoryHandle, `${path}${child.name}/`)
        }
      }
      await visit(await navigator.storage.getDirectory(), '')
      return found.sort()
    })

  test('deletes copies from several folders after a question, and one undo brings them back', async ({ page }) => {
    await page.addInitScript(() => Object.assign(window, { showDirectoryPicker: () => navigator.storage.getDirectory() }))
    await page.goto('./')
    const all = ['form.pdf', 'other.txt', 'sub/deep/form (2).pdf', 'sub/form (1).pdf']
    await page.evaluate(async (paths) => {
      for (const path of paths) {
        const names = path.split('/')
        const name = names.pop()!
        let folder = await navigator.storage.getDirectory()
        for (const part of names) folder = await folder.getDirectoryHandle(part, { create: true })
        const writable = await (await folder.getFileHandle(name, { create: true })).createWritable()
        await writable.write(path === 'other.txt' ? 'x' : 'form')
        await writable.close()
        // The oldest is the one that is kept.
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    }, all)
    await page.getByRole('button', { name: 'Add folder' }).first().click()
    await expect(page.locator('[data-row]')).toHaveCount(3)
    await find(page)
    const boxes = dialog(page).getByRole('checkbox')
    await expect(boxes).toHaveCount(3)
    await expect(boxes.first()).toBeDisabled()
    expect(await boxes.evaluateAll((all) => all.map((box) => (box as HTMLInputElement).checked))).toEqual([false, true, true])
    await dialog(page).getByRole('button', { name: 'Delete 2 files (8 B)' }).click()
    const question = page.getByRole('alertdialog', { name: 'Delete 2 items?' })
    await question.getByRole('button', { name: 'Cancel' }).click()
    expect(await listDisk(page)).toEqual(all)

    await find(page)
    await dialog(page).getByRole('button', { name: 'Delete 2 files (8 B)' }).click()
    await question.getByRole('button', { name: 'Delete' }).click()
    await expect.poll(() => listDisk(page)).toEqual(['form.pdf', 'other.txt'])
    await page.locator('.status').getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => listDisk(page)).toEqual(all)
  })
})
