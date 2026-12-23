import AxeBuilder from '@axe-core/playwright'
import { expect, openFiles, test, testFile } from './fixtures'

for (const width of [390, 1023, 1366]) {
  test(`has one main part with the list and the opened file at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 768 })
    await page.goto('./')
    const main = page.getByRole('main')
    const check = async () => {
      await expect(main).toHaveCount(1)
      const { violations } = await new AxeBuilder({ page }).withRules(['landmark-one-main', 'region']).analyze()
      expect(violations.map(({ id }) => id)).toEqual([])
    }
    await check()
    await openFiles(page, testFile('a.txt', 'text'), testFile('b.txt', 'text'))
    const row = main.getByRole('button', { name: 'a.txt', exact: true })
    await expect(row).toBeVisible()
    await check()
    await row.click()
    await expect(main.getByRole('textbox', { name: 'Contents of a.txt' })).toBeVisible()
    await check()
  })
}
