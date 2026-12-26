import { type Locator, type Page } from '@playwright/test'
import { contentsOf, expect, openFiles, test, testFile } from './fixtures'

test.beforeEach(async ({ page }) => {
  await page.goto('./')
})

async function openText(page: Page, content: string) {
  await openFiles(page, testFile('notes.txt', content))
  const area = page.getByRole('textbox', { name: 'Contents of notes.txt' })
  await expect(area).toBeVisible()
  return area
}

async function replaceAll(page: Page, from: string, to: string) {
  await page.getByRole('button', { name: 'Find and replace' }).click()
  await page.getByLabel('Find', { exact: true }).fill(from)
  await page.getByLabel('Replace with').fill(to)
  await page.getByRole('button', { name: 'Replace all' }).click()
}

const isText = async (area: Locator, text: string) => (await contentsOf(area)) === text

for (const { matches, line, lines } of [
  { matches: 40_000, line: 'the cat, dog '.repeat(40), lines: 1000 },
  { matches: 30_000, line: 'the cat, the dog on the mat, again', lines: 10_000 },
]) {
  test(`replaces ${matches} matches in ${lines} lines without a freeze`, async ({ page }) => {
    const old = `${line}\n`.repeat(lines)
    const replaced = old.replaceAll('the', 'teh')
    const area = await openText(page, old)
    await page.getByRole('button', { name: 'Find and replace' }).click()
    await page.getByLabel('Find', { exact: true }).fill('the')
    await page.getByLabel('Replace with').fill('teh')
    await expect(page.getByText(`${matches} matches`)).toBeVisible()
    const time = await page.getByRole('button', { name: 'Replace all' }).evaluate(async (button) => {
      const start = performance.now()
      ;(button as HTMLElement).click()
      await new Promise((painted) => requestAnimationFrame(() => setTimeout(painted)))
      return performance.now() - start
    })
    expect(time).toBeLessThan(1000)
    expect(await isText(area, replaced)).toBe(true)
    await page.keyboard.press('Control+z')
    expect(await isText(area, old)).toBe(true)
    await page.keyboard.press('Control+y')
    expect(await isText(area, replaced)).toBe(true)
  })
}

test('undoes typing before and after Replace all', async ({ page }) => {
  const area = await openText(page, 'A one\nB one')
  await area.press('Control+End')
  await page.keyboard.type('!')
  await replaceAll(page, 'one', 'two')
  await expect(area).toHaveContents('A two\nB two!')
  await expect(area).toBeFocused()
  await page.keyboard.type('?')
  await expect(area).toHaveContents('A two\nB two!?')

  for (const text of ['A two\nB two!', 'A one\nB one!', 'A one\nB one']) {
    await page.keyboard.press('Control+z')
    await expect(area).toHaveContents(text)
  }
  for (const text of ['A one\nB one!', 'A two\nB two!', 'A two\nB two!?']) {
    await page.keyboard.press('Control+Shift+z')
    await expect(area).toHaveContents(text)
  }
  await expect(page.getByRole('button', { name: 'Save' })).toBeEnabled()
})

const selected = (area: Locator) =>
  area.evaluate((element) => {
    type Drawn = { root: { view: { state: { selection: { main: { from: number; to: number } } } } } }
    const { from, to } = (element as unknown as { cmTile: Drawn }).cmTile.root.view.state.selection.main
    return [from, to]
  })

test('goes to the next match with Enter, without changing the text', async ({ page }) => {
  const text = `cat one\n${'line\n'.repeat(200)}cat two\ncat three\ndog\n`
  const area = await openText(page, text)
  await page.getByRole('button', { name: 'Find and replace' }).click()
  await page.getByLabel('Find', { exact: true }).fill('cat')
  const second = text.indexOf('cat two')
  const third = text.indexOf('cat three')
  for (const start of [0, second, third, 0, second]) {
    await page.keyboard.press('Enter')
    expect(await selected(area)).toEqual([start, start + 3])
    await expect(area).toBeFocused()
  }
  expect(await page.locator('.editor .cm-scroller').evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  await expect(area).toHaveContents(text)
})

for (const [action, act] of [
  ['an arrow key', (area: Locator) => area.press('ArrowRight')],
  ['a click', (area: Locator) => area.click({ position: { x: 300, y: 30 } })],
  ['typing', (area: Locator) => area.press('x')],
] as const) {
  test(`types a line break with Enter after ${action}`, async ({ page }) => {
    const area = await openText(page, 'cat\ncat')
    await page.getByRole('button', { name: 'Find and replace' }).click()
    await page.getByLabel('Find', { exact: true }).fill('cat')
    await page.keyboard.press('Enter')
    await act(area)
    await page.keyboard.press('Enter')
    expect((await contentsOf(area)).split('\n')).toHaveLength(3)
  })
}
