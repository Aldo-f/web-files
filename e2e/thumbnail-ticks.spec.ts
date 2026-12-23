import AxeBuilder from '@axe-core/playwright'
import { expect, openFiles, test, testFile } from './fixtures'

test('a tap just beside a tick selects the file and does not open it', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('a.txt', 'text'), testFile('b.txt', 'text'))
  await page.getByRole('button', { name: 'Thumbnails' }).click()
  const tick = page.getByRole('checkbox', { name: 'Select a.txt' })
  const { x, y, width, height } = (await tick.boundingBox())!
  await page.mouse.click(x + width + 6, y + height + 6)
  await expect(tick).toBeChecked()
  await page.mouse.click(x - 6, y - 6)
  await expect(tick).not.toBeChecked()
  await expect(page.getByRole('textbox', { name: 'Contents of a.txt' })).toBeHidden()

  const { violations } = await new AxeBuilder({ page }).withRules(['target-size']).analyze()
  expect(violations).toEqual([])
})
