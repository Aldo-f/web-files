import { expect, openFiles, test, testFile } from './fixtures'

test.use({ viewport: { width: 1280, height: 800 } })

for (const language of ['en', 'nl', 'fr', 'de']) {
  test(`cuts off no dates or buttons with wide text spacing in ${language}`, async ({ page }) => {
    await page.goto('./')
    await openFiles(page, testFile('a.txt', 'text'), testFile('b.txt', 'text'))
    await page.getByRole('combobox').selectOption(language)
    // The values of WCAG 1.4.12. The security policy blocks a style element, but not this.
    await page.evaluate(() => {
      const sheet = new CSSStyleSheet()
      sheet.replaceSync('* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important }')
      document.adoptedStyleSheets = [sheet]
    })
    const cutOff = () =>
      page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('td.modified, td.size, th button, .button, aside, .tools, .sort')]
          .filter((element) => element.checkVisibility() && element.getClientRects().length)
          .filter((element) => {
            const { right } = element.getBoundingClientRect()
            const box = element.parentElement!.getBoundingClientRect()
            return element.scrollWidth > element.clientWidth + 1 || (element.matches('.button, th button') && right > box.right + 1)
          })
          .map((element) => `${element.className || element.tagName}: ${element.textContent!.trim().slice(0, 40)}`),
      )
    expect(await cutOff()).toEqual([])
    await page.locator('tbody input').first().check()
    expect(await cutOff()).toEqual([])
    await page.locator('.view button').last().click()
    expect(await cutOff()).toEqual([])
  })
}
