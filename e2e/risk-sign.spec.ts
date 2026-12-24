import type { Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'

const LONG = `${'a very long name '.repeat(12)}.pdf.exe`
const program = (name: string) => testFile(name, new Uint8Array([0x4d, 0x5a, 0x90, 0]))
const row = (page: Page, name: string) => page.locator('[data-entry]', { hasText: name })

/** Empty space between the end of the name and the sign, and how wide both are, in pixels. */
const measure = (page: Page, name: string) =>
  row(page, name).evaluate((button) => {
    const label = button.querySelector('.label')!.getBoundingClientRect()
    const sign = button.querySelector('.sign')!.getBoundingClientRect()
    return { gap: sign.left - label.right, label: label.width, sign: sign.width, inside: sign.right <= button.getBoundingClientRect().right }
  })

test('puts the sign and what it means right after the name', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.goto('./')
  await openFiles(page, program('a.pdf.exe'), program('setup.exe'), program(LONG))
  for (const name of ['a.pdf.exe', 'setup.exe', LONG]) {
    const { gap, inside } = await measure(page, name)
    expect(gap).toBeGreaterThanOrEqual(0)
    expect(gap).toBeLessThanOrEqual(8)
    expect(inside).toBe(true)
  }
  await expect(row(page, 'a.pdf.exe').getByText('Dangerous', { exact: true })).toBeVisible()
  await expect(row(page, 'setup.exe').getByText('Be careful', { exact: true })).toBeVisible()
  await expect(row(page, 'a.pdf.exe')).toHaveAccessibleDescription(/^Dangerous: /)
})

test('shows another icon for each level, also in the thumbnails', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, program('a.pdf.exe'), program('setup.exe'))
  const shape = (name: string) => row(page, name).locator('.sign svg').innerHTML()
  expect(await shape('a.pdf.exe')).not.toBe(await shape('setup.exe'))
  await page.getByRole('button', { name: 'Thumbnails' }).click()
  await expect(row(page, 'a.pdf.exe').locator('.sign svg')).toBeVisible()
  expect(await shape('a.pdf.exe')).not.toBe(await shape('setup.exe'))
})

for (const view of ['List', 'Thumbnails']) {
  test(`explains the warning after a click on the sign in the view ${view}`, async ({ page }) => {
    await page.goto('./')
    await openFiles(page, program('a.pdf.exe'))
    await page.getByRole('button', { name: view, exact: true }).click()
    await row(page, 'a.pdf.exe').locator('.sign').click()
    await expect(page.getByText('Dangerous. A program that pretends to be')).toBeVisible()
  })
}

for (const language of ['en', 'nl', 'fr', 'de']) {
  test(`leaves room for a long name next to the sign in ${language}`, async ({ page }) => {
    await page.goto('./')
    await openFiles(page, program(LONG), program(`${'b'.repeat(200)}.exe`))
    await page.getByRole('combobox').selectOption(language)
    for (const width of [320, 390, 600, 700, 768, 800, 900, 1024, 1100, 1366]) {
      await page.setViewportSize({ width, height: 768 })
      for (const name of [LONG, `${'b'.repeat(200)}.exe`]) {
        const { label, gap, inside } = await measure(page, name)
        // The smallest phones have no more room, also without the word.
        expect(label, `${width}`).toBeGreaterThan(width === 320 ? 120 : 149)
        expect(gap).toBeLessThanOrEqual(8)
        expect(inside).toBe(true)
      }
    }
  })
}
