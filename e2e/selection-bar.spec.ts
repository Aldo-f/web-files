import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import AxeBuilder from '@axe-core/playwright'
import { type Locator, type Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'

const LANGUAGES = ['en', 'nl', 'fr', 'de']
const SIZES = [
  { width: 390, height: 844 },
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
  { width: 1366, height: 768 },
]

const entry = (page: Page, name: string) => page.locator('[data-entry]').filter({ hasText: name })
const checkbox = (page: Page, name: string) => page.locator('[data-row]').filter({ hasText: name }).getByRole('checkbox')
const bar = (page: Page) => page.locator('.bar')
const top = async (target: Locator) => (await target.boundingBox())!.y

/** What is on top at the middle of the element. */
const isCovered = (target: Locator) =>
  target.evaluate((element) => {
    const { left, top: y, width, height } = element.getBoundingClientRect()
    return !element.contains(document.elementFromPoint(left + width / 2, y + height / 2))
  })

async function makeZip() {
  const writer = new ZipWriter(new BlobWriter())
  await writer.add('in.txt', new TextReader('text'))
  return testFile('box.zip', new Uint8Array(await (await writer.close()).arrayBuffer()))
}

const manyFiles = Array.from({ length: 40 }, (_, index) => testFile(`${index + 10}.txt`, 'text'))

test.beforeEach(({ page }) => page.goto('./'))

test('ticking a file or a zip moves nothing, and a second click undoes the first', async ({ page }) => {
  await openFiles(page, testFile('a.txt', 'text'), testFile('b.txt', 'text'), await makeZip())
  await expect(entry(page, 'box.zip')).toBeVisible()
  for (const language of LANGUAGES) {
    await page.getByRole('combobox').selectOption(language)
    for (const size of SIZES) {
      await page.setViewportSize(size)
      for (const name of ['a.txt', 'box.zip']) {
        await checkbox(page, name).scrollIntoViewIfNeeded()
        const before = { list: await top(entry(page, name)), bar: (await bar(page).boundingBox())!.height }
        const { x, y, width, height } = (await checkbox(page, name).boundingBox())!
        await page.mouse.click(x + width / 2, y + height / 2)
        await expect(page.locator('[data-row].selected')).toHaveCount(1)
        const after = { list: await top(entry(page, name)), bar: (await bar(page).boundingBox())!.height }
        expect(after, `${language} ${size.width} ${name}`).toEqual(before)
        await page.mouse.click(x + width / 2, y + height / 2)
        await expect(page.locator('[data-row].selected')).toHaveCount(0)
      }
    }
  }
})

test('opening and closing a file moves nothing while files are ticked', async ({ page }) => {
  await openFiles(page, testFile('a.txt', 'text'), testFile('b.txt', 'text'))
  await checkbox(page, 'b.txt').check()
  for (const language of LANGUAGES) {
    await page.getByRole('combobox').selectOption(language)
    for (const size of SIZES.slice(2)) {
      await page.setViewportSize(size)
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
      const before = await top(entry(page, 'a.txt'))
      await entry(page, 'a.txt').click()
      await expect(page.locator('.editor .cm-content')).toBeVisible()
      expect(await top(entry(page, 'a.txt')), `${language} ${size.width} open`).toBeCloseTo(before, 0)
      await page.locator('section header button').last().click()
      await expect(page.locator('section')).toHaveCount(0)
      expect(await top(entry(page, 'a.txt')), `${language} ${size.width} closed`).toBeCloseTo(before, 0)
    }
  }
})

for (const width of [320, 390, 640, 1366]) {
  test(`every action can be used in one row at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 568 })
    await openFiles(page, testFile('a.txt', 'text'), testFile('b.txt', 'text'), await makeZip())
    await checkbox(page, 'box.zip').check()
    for (const language of LANGUAGES) {
      await page.getByRole('combobox').selectOption(language)
      const { height } = (await bar(page).boundingBox())!
      expect(height, language).toBeLessThan(56)
      const more = bar(page).locator('[aria-expanded]')
      const hasMore = await more.isVisible()
      if (width < 1366) expect(hasMore, language).toBe(true)
      if (hasMore) await more.click()
      const buttons = bar(page).locator('button:visible:not([aria-expanded], .icon-button)')
      await expect(buttons).toHaveCount(8)
      const covered = await Promise.all((await buttons.all()).map(isCovered))
      expect(covered, language).toEqual(covered.map(() => false))
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), language).toBe(true)
      if (language === 'en') {
        const { violations } = await new AxeBuilder({ page }).include('.bar').analyze()
        expect(violations.map(({ id }) => id)).toEqual([])
      }
      if (hasMore) await more.click()
    }
  })
}

// Not every phone has the same font, so the texts can be wider than here.
for (const { width, spacing } of [{ width: 360, spacing: '0' }, { width: 390, spacing: '0' }, { width: 360, spacing: '0.08em' }]) {
  test(`Download is next to More at ${width} px with ${spacing} between letters`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.evaluate((value) => {
      const sheet = new CSSStyleSheet()
      sheet.replaceSync(`* { letter-spacing: ${value} !important }`)
      document.adoptedStyleSheets = [sheet]
    }, spacing)
    await openFiles(page, ...manyFiles)
    const texts = { en: 'Download', nl: 'Downloaden', fr: 'Télécharger', de: 'Herunterladen' }
    for (const [language, text] of Object.entries(texts)) {
      await page.getByRole('combobox').selectOption(language)
      const all = page.locator('thead input')
      for (const count of [1, 2, 40]) {
        await all.setChecked(true)
        if (count < 40) {
          await all.setChecked(false)
          for (let index = 0; index < count; index++) await page.locator('[data-row] input').nth(index).check()
        }
        await expect(bar(page).locator('.count')).toContainText(String(count))
        if (spacing !== '0' && language === 'nl') await expect(bar(page).locator('.number')).toBeVisible()
        const download = bar(page).locator('[data-action]').first()
        await expect(download, `${language} ${count}`).toBeVisible()
        expect((await download.innerText()).trim()).toBe(text)
        await expect(download).toHaveAccessibleName(new RegExp(text, 'i'))
        await expect(bar(page).locator('[aria-expanded]')).toBeVisible()
        expect(await isCovered(download), `${language} ${count}`).toBe(false)
      }
    }
  })
}

// Pictures have the most actions, and the text can be wider than here.
for (const spacing of ['0', '0.08em']) {
  test(`Delete stays in the bar for a picture with ${spacing} between letters`, async ({ page }) => {
    await page.evaluate((value) => {
      const sheet = new CSSStyleSheet()
      sheet.replaceSync(`* { letter-spacing: ${value} !important }`)
      document.adoptedStyleSheets = [sheet]
    }, spacing)
    await openFiles(page, testFile('a.txt', 'text'), testFile('b.png', 'picture'))
    await checkbox(page, 'b.png').check()
    const more = bar(page).locator('[aria-expanded]')
    const names = { en: 'Delete', nl: 'Verwijderen', fr: 'Supprimer', de: 'Löschen' }
    for (const [language, name] of Object.entries(names)) {
      await page.getByRole('combobox').selectOption(language)
      for (const width of [768, 1024, 1280]) {
        await page.setViewportSize({ width, height: 720 })
        await expect(more, `${language} ${width}`).toBeVisible()
        const remove = bar(page).locator('[data-action]').filter({ hasText: name })
        await expect(remove, `${language} ${width}`).toBeVisible()
        expect(await isCovered(remove), `${language} ${width}`).toBe(false)
        expect((await bar(page).boundingBox())!.height, `${language} ${width}`).toBeLessThan(56)
      }
    }
  })
}

test('More works with the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openFiles(page, testFile('a.txt', 'text'), testFile('b.txt', 'text'))
  await checkbox(page, 'a.txt').check()
  const more = page.getByRole('button', { name: 'More' })
  const rename = bar(page).getByRole('button', { name: 'Rename' })
  await more.press('Enter')
  await expect(more).toHaveAttribute('aria-expanded', 'true')
  await expect(rename).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(bar(page).locator('li button').first()).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(rename).toBeHidden()
  await expect(more).toBeFocused()
  // Esc in the menu only closes the menu.
  await expect(bar(page).getByText('1 selected')).toBeVisible()

  await more.press('Enter')
  await rename.press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(more).toBeFocused()

  await more.click()
  await page.mouse.click(200, 5)
  await expect(rename).toBeHidden()
})

test('covers no file, no focus and no message on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 })
  await openFiles(page, ...manyFiles)
  await page.locator('[data-entry]').first().focus()
  for (let step = 0; step < 39; step++) {
    await page.keyboard.press('ArrowDown')
    expect(await isCovered(page.locator('[data-entry]:focus')), `row ${step}`).toBe(false)
  }
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  expect(await isCovered(page.locator('[data-entry]').last())).toBe(false)

  await page.keyboard.press('Delete')
  await expect(page.locator('.toast')).toBeVisible()
  // Not by name: the order depends on the millisecond each file was made, so any file can be the deleted one.
  await page.locator('[data-row]').last().getByRole('checkbox').check()
  const message = (await page.locator('.toast').boundingBox())!
  expect(message.y + message.height).toBeLessThanOrEqual(await top(bar(page)))
  expect(await isCovered(page.locator('.toast').getByRole('button', { name: 'Undo' }))).toBe(false)
})

test('search stays during a selection, and results from subfolders have none', async ({ page }) => {
  await openFiles(page, testFile('a.txt', 'text'), testFile('b.txt', 'text'))
  await expect(page.getByText('Tick files to copy, move, rename or delete them.')).toBeVisible()
  await checkbox(page, 'a.txt').check()
  await page.getByRole('searchbox').fill('a')
  await expect(bar(page).getByText('1 selected')).toBeVisible()
  await page.getByRole('checkbox', { name: 'Also in subfolders and zips' }).check()
  await expect(bar(page).getByText('1 selected')).toBeHidden()
  await page.getByRole('checkbox', { name: 'Also in subfolders and zips' }).uncheck()
  await expect(page.locator('[data-row].selected')).toHaveCount(0)
})
