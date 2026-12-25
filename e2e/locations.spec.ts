import type { Page } from '@playwright/test'
import { chooseAction, expect, openFiles, test, testFile } from './fixtures'

test.skip(({ browserName }) => browserName !== 'chromium', 'Only Chrome and Edge can add a folder')

/** Two folders that are both called "disk", such as on a PC and on a USB stick. */
async function addTwoDisks(page: Page) {
  await page.addInitScript(() => {
    let place = 0
    const showDirectoryPicker = async () => {
      const root = await navigator.storage.getDirectory()
      const parent = await root.getDirectoryHandle(`place${++place}`, { create: true })
      const disk = await parent.getDirectoryHandle('disk', { create: true })
      await disk.getDirectoryHandle(`inside${place}`, { create: true })
      await disk.getFileHandle('a.txt', { create: true })
      return disk
    }
    Object.assign(window, { showDirectoryPicker })
  })
  await page.goto('./')
  for (let count = 0; count < 2; count++) await page.getByRole('button', { name: 'Add folder' }).first().click()
  await expect(names(page)).toHaveText(['disk', 'disk (2)'])
}

const names = (page: Page) => page.getByRole('navigation', { name: 'Locations' }).locator('.location bdi')

test('two folders with the same name can be told apart, also after a reload', async ({ page }) => {
  await addTwoDisks(page)
  await page.getByRole('checkbox', { name: 'Select a.txt' }).check()
  await chooseAction(page, 'Copy to')
  const starts = page.getByRole('dialog').locator('.folders button')
  // It starts in the open folder.
  await expect(starts).toHaveText(['inside2'])
  await page.getByRole('dialog').getByRole('button', { name: 'Folders' }).click()
  await expect(starts).toHaveText(['disk', 'disk (2)Open now'])
  await page.keyboard.press('Escape')

  await page.reload()
  await expect(names(page)).toHaveCount(2)
  await page.getByRole('navigation', { name: 'Locations' }).getByRole('button', { name: /^disk \(2\) Real files/ }).click()
  await expect(page.locator('[data-entry]').filter({ hasText: 'inside2' })).toBeVisible()
})

test('a typed name stays after a reload, and never renames the folder', async ({ page }) => {
  await addTwoDisks(page)
  await page.getByRole('button', { name: 'Change the name of disk (2) in this list' }).click()
  const field = page.getByRole('dialog').getByRole('textbox', { name: 'Name in this list' })
  await field.fill('DISK')
  await page.keyboard.press('Enter')
  await expect(page.getByText('Another item in the list already has this name.')).toBeVisible()
  await field.fill('USB stick')
  await page.keyboard.press('Enter')
  await expect(names(page)).toHaveText(['disk', 'USB stick'])

  await page.reload()
  await expect(names(page).filter({ hasText: 'USB stick' })).toBeVisible()
  const isUnchanged = await page.evaluate(async () => {
    const parent = await (await navigator.storage.getDirectory()).getDirectoryHandle('place2')
    return !!(await parent.getDirectoryHandle('disk'))
  })
  expect(isUnchanged).toBe(true)
})

test('the dialog marks the folder that is open', async ({ page }) => {
  await addTwoDisks(page)
  await page.getByRole('button', { name: 'New folder' }).click()
  await page.getByRole('dialog').getByRole('textbox').fill('other')
  await page.keyboard.press('Enter')
  await page.locator('[data-entry]').filter({ hasText: 'inside2' }).click()
  await page.getByRole('button', { name: 'New folder' }).click()
  await page.getByRole('dialog').getByRole('textbox').fill('deep')
  await page.keyboard.press('Enter')
  await page.getByRole('checkbox', { name: 'Select deep' }).check()
  await chooseAction(page, 'Copy to')
  const folders = page.getByRole('dialog').locator('.folders button')
  await expect(folders).toHaveText(['deepSelected'])
  await page.getByRole('dialog').getByRole('button', { name: 'Folders' }).click()
  await folders.filter({ hasText: 'disk (2)' }).click()
  await expect(folders).toHaveText(['inside2Open now', 'other'])
})

test('the bar and the sidebar name the kind of place, and real files look different', async ({ page }) => {
  await addTwoDisks(page)
  const banner = page.locator('.above .zip')
  const state = page.locator('.location[aria-current]')
  const border = () => banner.evaluate((element) => getComputedStyle(element).borderTopColor)
  const icon = (place: typeof banner) => place.locator('svg').first().evaluate((element) => element.innerHTML)

  await expect(banner.locator('strong')).toHaveText('Real files.')
  await expect(state).toContainText('Real files')
  await expect(banner).not.toContainText('on this PC')
  expect(await icon(banner)).toBe(await icon(state))
  const real = { border: await border(), icon: await icon(banner) }

  await openFiles(page, testFile('a.txt', 'text'), testFile('b.txt', 'text'))
  await expect(banner.locator('strong')).toHaveText('Working copy.')
  await expect(state).toContainText('Working copy')
  expect(await icon(banner)).toBe(await icon(state))
  expect(await icon(banner)).not.toBe(real.icon)
  expect(await border()).not.toBe(real.border)
})

test('a folder that is chosen again keeps a typed name, but not a number', async ({ page }) => {
  await addTwoDisks(page)
  const removeFolder = (place: number) =>
    page.evaluate(async (number) => {
      const root = await navigator.storage.getDirectory()
      await (await root.getDirectoryHandle(`place${number}`)).removeEntry('disk', { recursive: true })
      const work = await root.getDirectoryHandle(`work${number}`, { create: true })
      Object.assign(window, { showDirectoryPicker: async () => work })
      window.dispatchEvent(new Event('focus'))
    }, place)
  const chooseAgain = () => page.getByRole('button', { name: 'Choose the folder again' }).click()

  await removeFolder(2)
  await chooseAgain()
  await expect(names(page)).toHaveText(['disk', 'work2'])

  await page.getByRole('button', { name: 'Change the name of disk in this list' }).click()
  await page.getByRole('dialog').getByRole('textbox', { name: 'Name in this list' }).fill('USB stick')
  await page.keyboard.press('Enter')
  await page.locator('.location').first().click()
  await removeFolder(1)
  await chooseAgain()
  await expect(names(page)).toHaveText(['USB stick', 'work2'])
})
