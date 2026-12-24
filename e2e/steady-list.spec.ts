import { type Page } from '@playwright/test'
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import { expect, openFiles, test, testFile } from './fixtures'

const SIZES = [
  { width: 1366, height: 768 },
  { width: 1280, height: 720 },
  { width: 1920, height: 1080 },
]
const LANGUAGES = ['en', 'nl', 'fr', 'de']
const TRASH = 'Deleted files (Web Files)'

/** A folder of the browser itself takes the place of a real one, which needs a dialog to pick. */
async function openRealFolder(page: Page) {
  await page.addInitScript(() => {
    const allowed = async () => 'granted' as const
    Object.assign(FileSystemDirectoryHandle.prototype, { queryPermission: allowed, requestPermission: allowed })
    Object.assign(window, { showDirectoryPicker: async () => (await navigator.storage.getDirectory()).getDirectoryHandle('disk') })
  })
  await page.goto('./')
  await page.evaluate(async (trash) => {
    const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle('disk', { create: true })
    for (const folder of [disk, await disk.getDirectoryHandle(trash, { create: true })]) {
      const writable = await (await folder.getFileHandle('a.txt', { create: true })).createWritable()
      await writable.write('text')
      await writable.close()
    }
  }, TRASH)
  await page.getByRole('button', { name: 'Add folder' }).click()
}

async function makeZip(...names: string[]) {
  const writer = new ZipWriter(new BlobWriter())
  for (const name of names) await writer.add(name, new TextReader('text'))
  return testFile('box.zip', new Uint8Array(await (await writer.close()).arrayBuffer()))
}

const PLACES: Record<string, (page: Page) => Promise<unknown>> = {
  'a working copy': (page) => openFiles(page, testFile('a.txt', 'text'), testFile('b.txt', 'text')),
  'a zip': async (page) => openFiles(page, await makeZip('a.txt', 'b.txt', 'run.exe')),
  'a real folder': openRealFolder,
  'the folder for deleted files': async (page) => {
    await openRealFolder(page)
    await page.getByRole('button', { name: TRASH, exact: true }).click()
  },
}

test('the list stays in place after all suspicious files are shown', async ({ page }) => {
  await page.setViewportSize(SIZES[0]!)
  await page.goto('./')
  const programs = Array.from({ length: 5 }, (_, index) => `a-program-with-a-long-name-${index}.exe`)
  await openFiles(page, await makeZip('a.txt', ...programs))
  await page.getByRole('button', { name: 'Show all' }).click()
  const row = page.locator('[data-entry]').filter({ hasText: 'a.txt' })
  const before = (await row.boundingBox())!.y
  await row.click()
  await expect(page.locator('.editor textarea')).toBeVisible()
  expect((await row.boundingBox())!.y).toBeCloseTo(before, 0)
})

for (const [place, open] of Object.entries(PLACES)) {
  test(`the list stays in place in ${place} when a file opens or closes`, async ({ page }) => {
    await page.goto('./')
    await open(page)
    const row = page.locator('[data-entry]').filter({ hasText: 'a.txt' })
    const top = async () => (await row.boundingBox())!.y
    for (const language of LANGUAGES) {
      await page.getByRole('combobox').selectOption(language)
      for (const size of SIZES) {
        await page.setViewportSize(size)
        // The app hears about the new size just before the next frame.
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
        const before = await top()
        await row.click()
        await expect(page.locator('.editor textarea')).toBeVisible()
        expect(await top(), `${language} ${size.width} open`).toBeCloseTo(before, 0)
        await page.locator('section header button').last().click()
        await expect(page.locator('section')).toHaveCount(0)
        expect(await top(), `${language} ${size.width} closed`).toBeCloseTo(before, 0)
      }
    }
  })
}

test('reserves no room where an opened file replaces the list', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 700 })
  await page.goto('./')
  await openFiles(page, testFile('a.txt', 'text'), testFile('b.txt', 'text'))
  const lines = await page.locator('.zip').evaluate((banner) => banner.getBoundingClientRect().height)
  await page.locator('.above').evaluate((above) => above.style.removeProperty('--room'))
  expect(await page.locator('.zip').evaluate((banner) => banner.getBoundingClientRect().height)).toBe(lines)
})
