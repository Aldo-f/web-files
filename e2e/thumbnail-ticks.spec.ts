import AxeBuilder from '@axe-core/playwright'
import { expect, openFiles, test, testFile } from './fixtures'

test('a tap just beside a tick selects the file and does not open it', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('a.txt', 'text'), testFile('b.txt', 'text'))
  await page.getByRole('button', { name: 'Thumbnails' }).click()
  const tick = page.getByRole('checkbox', { name: 'Select a.txt' })
  const { x, y, width, height } = (await tick.boundingBox())!
  const places = [[width + 10, height / 2], [width / 2, height + 10], [-6, -6], [width + 10, height + 10]] as const
  for (const [index, [right, down]] of places.entries()) {
    await page.mouse.click(x + right, y + down)
    await expect(tick).toBeChecked({ checked: index % 2 === 0 })
  }
  await expect(page.getByRole('textbox', { name: 'Contents of a.txt' })).toBeHidden()

  const { violations } = await new AxeBuilder({ page }).withRules(['target-size']).analyze()
  expect(violations).toEqual([])
})
