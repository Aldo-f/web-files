import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'

test.skip(({ browserName }) => browserName !== 'chromium', 'Only Chrome and Edge can add a folder')

/** The browser's private folder stands in for a picked one, because tests can't use the picker. */
async function openDisk(page: Page) {
  await page.addInitScript(() => {
    Object.assign(window, { showDirectoryPicker: () => navigator.storage.getDirectory() })
  })
  await page.goto('./')
}

async function writeFiles(page: Page, files: Record<string, string>) {
  await page.evaluate(async (contents) => {
    for (const [path, content] of Object.entries(contents)) {
      const parts = path.split('/')
      const name = parts.pop()!
      let folder = await navigator.storage.getDirectory()
      for (const part of parts) folder = await folder.getDirectoryHandle(part, { create: true })
      const writable = await (await folder.getFileHandle(name, { create: true })).createWritable()
      await writable.write(content)
      await writable.close()
    }
  }, files)
}

const readFolder = (page: Page, name: string) =>
  page.evaluate(async (folderName) => {
    const root = await navigator.storage.getDirectory()
    const contents: string[] = []
    const folder = await root.getDirectoryHandle(folderName, { create: true })
    for await (const child of folder.values()) {
      if (child.kind === 'file') contents.push(await (await (child as FileSystemFileHandle).getFile()).text())
    }
    return contents.sort()
  }, name)

test('two tabs that move the same names to one folder keep every file', async ({ page, context }) => {
  const other = await context.newPage()
  await Promise.all([openDisk(page), openDisk(other)])
  const names = Array.from({ length: 30 }, (_, index) => `f${index}.txt`)
  const files = ['one', 'two'].flatMap((folder) => names.map((name) => [`${folder}/${name}`, `${folder} ${name}`]))
  await writeFiles(page, { ...Object.fromEntries(files), 'dst/keep.txt': 'keep' })

  const prepare = async (tab: Page, source: string) => {
    await tab.getByRole('button', { name: 'Add folder' }).first().click()
    await tab.getByRole('button', { name: source, exact: true }).click()
    await tab.getByRole('checkbox', { name: 'Select all' }).check()
    await tab.getByRole('button', { name: 'Move to' }).click()
    const dialog = tab.getByRole('dialog')
    await dialog.getByRole('list').getByRole('button').first().click()
    await dialog.getByRole('button', { name: 'dst', exact: true }).click()
    return dialog.getByRole('button', { name: 'Move here' })
  }
  const confirms = [await prepare(page, 'one'), await prepare(other, 'two')]
  await Promise.all(confirms.map((confirm) => confirm.click()))
  for (const tab of [page, other]) await expect(tab.getByText('Moved 30 items to “dst”.')).toBeVisible()

  expect(await readFolder(page, 'dst')).toEqual(['keep', ...files.map(([, content]) => content)].sort())
  expect(await readFolder(page, 'one')).toEqual([])
  expect(await readFolder(page, 'two')).toEqual([])
})
