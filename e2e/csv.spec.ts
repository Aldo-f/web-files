import { expect, openFiles, test, testFile } from './fixtures'

test('a CSV is a table, and the text can still be edited', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('orders.csv', 'name;price\n"Jansen; Piet";00123\n'))
  const table = page.getByRole('table', { name: 'orders.csv' })
  const notSaved = page.getByText('Not saved').filter({ visible: true })
  await expect(table.getByRole('cell', { name: 'Jansen; Piet', exact: true })).toBeVisible()
  await expect(table.getByRole('cell', { name: '00123', exact: true })).toBeVisible()
  await expect(page.getByText('Rows: 2')).toBeVisible()
  await expect(page.getByText('Simple view')).toHaveCount(0)

  await page.getByRole('button', { name: 'Text', exact: true }).press('Enter')
  const text = page.getByRole('textbox', { name: 'Contents of orders.csv' })
  await expect(table).toHaveCount(0)
  await text.press('Control+End')
  await text.pressSequentially('new;12,50')

  await page.getByRole('button', { name: 'Table', exact: true }).press('Space')
  await expect(text).toBeHidden()
  await expect(table.getByRole('cell', { name: '12,50', exact: true })).toBeVisible()
  await expect(notSaved).toBeVisible()

  await page.getByRole('button', { name: 'Text', exact: true }).click()
  await expect(text).toHaveValue('name;price\n"Jansen; Piet";00123\nnew;12,50')
  await text.press('Control+z')
  await expect(text).not.toHaveValue(/new;12,50$/)
  await text.press('Control+y')
  await page.getByRole('button', { name: 'Table', exact: true }).click()
  await page.getByRole('button', { name: 'Table', exact: true }).press('Control+s')
  await expect(notSaved).toHaveCount(0)
  await expect(table.getByRole('cell', { name: '12,50', exact: true })).toBeVisible()
})

test('a CSV of 20 MB shows its first rows quickly, and then how many there are', async ({ page }) => {
  await page.goto('./')
  const line = 'Jansen;Piet;00123;12,50\n'
  const count = Math.ceil((20 * 1024 * 1024) / line.length)
  await openFiles(page, testFile('large.csv', line.repeat(count)))
  await expect(page.getByRole('cell', { name: '00123', exact: true }).first()).toBeVisible()
  await expect(page.getByText(`Rows: ${count.toLocaleString('en')}`)).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('Only the first 500 rows')).toBeVisible()
  // Timed in the page, because sending the file to the browser takes long too.
  await page.getByRole('button', { name: 'Close file' }).click()
  const times = await page.evaluate(async () => {
    let longest = 0
    let last = performance.now()
    const timer = setInterval(() => {
      longest = Math.max(longest, performance.now() - last)
      last = performance.now()
    }, 10)
    const start = performance.now()
    document.querySelector<HTMLElement>('[data-entry]')!.click()
    while (!document.querySelector('.page table tbody td')) await new Promise((done) => setTimeout(done, 5))
    const shown = performance.now() - start
    while (!/Rows: /.test(document.body.innerText)) await new Promise((done) => setTimeout(done, 50))
    clearInterval(timer)
    return { shown, longest }
  })
  expect(times.shown).toBeLessThan(1000)
  expect(times.longest).toBeLessThan(1000)
  console.log(times)
})
