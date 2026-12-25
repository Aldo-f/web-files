import AxeBuilder from '@axe-core/playwright'
import { devices, type Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'

const row = (page: Page, name: string) => page.locator('[data-row]').filter({ hasText: name })
const entry = (page: Page, name: string) => row(page, name).locator('[data-entry]')
const menu = (page: Page) => page.getByRole('menu')
const labels = (page: Page) => menu(page).getByRole('menuitem').locator('span').allTextContents()
const barLabels = (page: Page) =>
  page.locator('.bar [data-action]').evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')!))

async function openThree(page: Page) {
  await openFiles(page, testFile('a.txt', 'a'), testFile('b.txt', 'b'), testFile('c.txt', 'c'))
  await expect(entry(page, 'c.txt')).toBeVisible()
}

test.beforeEach(({ page }) => page.goto('./'))

test('right click offers what the bar offers, for one file or the selection', async ({ page }) => {
  await openThree(page)
  await entry(page, 'a.txt').click({ button: 'right' })
  await expect(menu(page)).toHaveAccessibleName('Actions for a.txt')
  expect(await labels(page)).toEqual(['Open', 'Download', 'Copy to', 'Move to', 'Rename', 'Create zip', 'Delete'])
  await expect(menu(page).getByRole('menuitem', { name: 'Open' })).toBeFocused()
  const { violations } = await new AxeBuilder({ page }).analyze()
  expect(violations.map(({ id, nodes }) => [id, nodes.map(({ html }) => html)])).toEqual([])

  await page.keyboard.press('Escape')
  await expect(menu(page)).toBeHidden()
  await expect(entry(page, 'a.txt')).toBeFocused()

  await row(page, 'a.txt').getByRole('checkbox').check()
  await row(page, 'b.txt').getByRole('checkbox').check()
  await entry(page, 'b.txt').click({ button: 'right' })
  await expect(menu(page)).toHaveAccessibleName('2 selected')
  expect((await labels(page)).sort()).toEqual((await barLabels(page)).sort())

  // Another file is not part of the selection, and the selection stays.
  await page.keyboard.press('Escape')
  await entry(page, 'c.txt').click({ button: 'right' })
  await expect(menu(page)).toHaveAccessibleName('Actions for c.txt')
  await menu(page).getByRole('menuitem', { name: 'Delete' }).click()
  await expect(row(page, 'c.txt')).toHaveCount(0)
  await expect(page.locator('[data-row].selected')).toHaveCount(2)
})

test('works with only the keyboard, also after a dialog', async ({ page, browserName }) => {
  await openThree(page)
  await entry(page, 'b.txt').focus()
  if (browserName === 'chromium') await page.keyboard.press('Shift+F10')
  // In Firefox this comes from the system, and not from the keys of a test.
  else await entry(page, 'b.txt').dispatchEvent('contextmenu', { button: 0, shiftKey: true })
  await expect(menu(page)).toHaveAccessibleName('Actions for b.txt')
  await expect(menu(page).getByRole('menuitem', { name: 'Open' })).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(menu(page).getByRole('menuitem', { name: 'Delete' })).toBeFocused()
  await page.keyboard.press('Home')
  for (let presses = 0; presses < 4; presses++) await page.keyboard.press('ArrowDown')
  await expect(menu(page).getByRole('menuitem', { name: 'Rename' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect(menu(page)).toBeHidden()
  await page.keyboard.press('Escape')
  await expect(entry(page, 'b.txt')).toBeFocused()
})

test('stays inside the window, in the list and the grid', async ({ page }) => {
  await openThree(page)
  await page.setViewportSize({ width: 900, height: 420 })
  for (const view of [/List/, /Grid|Thumbnails|Tiles/]) {
    await page.getByRole('group', { name: 'View' }).getByRole('button', { name: view }).click()
    for (const name of ['a.txt', 'c.txt']) {
      await row(page, name).hover()
      await row(page, name).getByRole('button', { name: `Actions for ${name}` }).click()
      const { x, y, width, height } = (await menu(page).locator('..').boundingBox())!
      expect(x).toBeGreaterThanOrEqual(0)
      expect(y).toBeGreaterThanOrEqual(0)
      expect(x + width).toBeLessThanOrEqual(900)
      expect(y + height).toBeLessThanOrEqual(420)
      await page.keyboard.press('Escape')
    }
  }
})

test('leaves the menu of the browser to Shift, and to the rest of the page', async ({ page }) => {
  await openThree(page)
  const isLeft = (selector: string, shiftKey: boolean) =>
    page.locator(selector).first().evaluate(
      (element, shift) =>
        element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, shiftKey: shift })),
      shiftKey,
    )
  expect(await isLeft('[data-entry]', true)).toBe(true)
  expect(await isLeft('input[type=search]', false)).toBe(true)
  await expect(menu(page)).toBeHidden()
  expect(await isLeft('[data-entry]', false)).toBe(false)
  await expect(menu(page)).toBeVisible()
})

test.describe('with a finger', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'Only Chromium can be given real touches')
  const { viewport, hasTouch } = devices['Pixel 7']
  test.use({ viewport, hasTouch })

  async function hold(page: Page, name: string, time: number, distance = 0) {
    const client = await page.context().newCDPSession(page)
    // Real touches don't scroll first, and the bar can be on top of the file.
    await entry(page, name).evaluate((element) => element.scrollIntoView({ block: 'center' }))
    const { x, y, width, height } = (await entry(page, name).boundingBox())!
    const at = { x: x + width / 2, y: y + height / 2 }
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    if (distance) await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: at.x, y: at.y + distance }] })
    await page.waitForTimeout(time)
    const wasOpen = await menu(page).isVisible()
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    return wasOpen
  }

  test('a long press opens the menu when the finger is lifted, and nothing else', async ({ page }) => {
    await openThree(page)
    expect(await hold(page, 'b.txt', 700)).toBe(false)
    await expect(menu(page)).toHaveAccessibleName('Actions for b.txt')
    // A tap that comes late would choose an action or open the file.
    await page.waitForTimeout(500)
    await expect(menu(page)).toBeVisible()
    await expect(page.locator('.app.with-pane')).toHaveCount(0)

    const sheet = (await menu(page).locator('..').boundingBox())!
    expect(sheet.y + sheet.height).toBeCloseTo(page.viewportSize()!.height, 0)
    for (const item of await menu(page).getByRole('menuitem').all()) {
      expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(41)
    }
    // On the file that is under the shade.
    const { x, y } = (await entry(page, 'a.txt').boundingBox())!
    await page.touchscreen.tap(x + 60, y + 10)
    await expect(menu(page)).toBeHidden()
    await expect(page.locator('.app.with-pane')).toHaveCount(0)
  })

  test('a finger that moves opens no menu, and a tap opens the file', async ({ page }) => {
    await openThree(page)
    await hold(page, 'b.txt', 700, 30)
    await page.waitForTimeout(200)
    await expect(menu(page)).toBeHidden()
    await entry(page, 'b.txt').tap()
    await expect(page.locator('.app.with-pane')).toHaveCount(1)
  })
})
