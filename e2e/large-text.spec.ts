import { expect, openFiles, test, testFile } from './fixtures'

// Firefox takes its text size from here, and Chromium from the command below.
test.use({ launchOptions: { firefoxUserPrefs: { 'font.size.variable.x-western': 32 } } })

test('a file can be opened with text twice as large', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  if (browserName === 'chromium') {
    const browser = await page.context().newCDPSession(page)
    await browser.send('Page.setFontSizes', { fontSizes: { standard: 32 } })
  }
  await page.goto('./')
  expect(await page.evaluate(() => matchMedia('(max-width: 48rem)').matches)).toBe(true)
  await openFiles(page, ...Array.from({ length: 10 }, (_, index) => testFile(`file${index}.txt`, 'text')))
  await page.getByRole('button', { name: 'file5.txt', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Contents of file5.txt' })).toBeInViewport()
})
