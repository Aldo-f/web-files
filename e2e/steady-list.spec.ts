import { utimesSync, writeFileSync } from 'node:fs'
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
  await expect(page.locator('.editor .cm-content')).toBeVisible()
  expect((await row.boundingBox())!.y).toBeCloseTo(before, 0)
})

test('a row stays as high with a date on one line, on two lines and without a date', async ({ page }, testInfo) => {
  // Not the time of the test, because "10:12 AM" is longer than "9:12 AM".
  const paths = [[10, 12], [12, 58]].map(([hour, minute]) => {
    const path = testInfo.outputPath(`${hour}.txt`)
    writeFileSync(path, 'text')
    const time = new Date(2026, 11, 28, hour, minute)
    utimesSync(path, time, time)
    return path
  })
  await page.setViewportSize(SIZES[0]!)
  await page.goto('./')
  await page.locator('input[type=file]').first().setInputFiles(paths)
  await expect(page.locator('[data-row]')).toHaveCount(2)

  // Fonts differ, so the space between the letters decides how many lines there are.
  const DATES = {
    'one line': { letterSpacing: '-2px' },
    'two lines': { letterSpacing: '4px' },
    'no date': { display: 'none' },
  }
  const measure = (style: Record<string, string>) =>
    page.locator('[data-row]').evaluateAll((rows, style) =>
      rows.map((row) => {
        const cell = row.querySelector<HTMLElement>('td.modified')!
        Object.assign(cell.style, { letterSpacing: '', display: '' }, style)
        const range = document.createRange()
        range.selectNodeContents(cell)
        const isCut = [cell, row.querySelector('td.size')!].some(
          (part) => part.scrollWidth > part.clientWidth || part.scrollHeight > part.clientHeight,
        )
        const lines = new Set([...range.getClientRects()].filter(({ width }) => width).map(({ top }) => Math.round(top)))
        return { height: row.getBoundingClientRect().height, lines: lines.size, isCut }
      }), style)

  for (const language of LANGUAGES) {
    await page.getByRole('combobox').selectOption(language)
    const normal = (await measure(DATES['no date'])).map(({ height }) => height)
    // As people see it, on however many lines this font needs.
    const shown = (await measure({})).map(({ height, isCut }) => ({ height, isCut }))
    expect(shown, language).toEqual(normal.map((height) => ({ height, isCut: false })))
    for (const [name, lines] of [['one line', 1], ['two lines', 2]] as const) {
      const expected = normal.map((height) => ({ height, lines, isCut: false }))
      expect(await measure(DATES[name]), `${language} ${name}`).toEqual(expected)
    }
  }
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
        await expect(page.locator('.editor .cm-content')).toBeVisible()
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
