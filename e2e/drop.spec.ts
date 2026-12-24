import type { Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'

/** Drops the folder "bad", with a file that can be read and one that another program is using. */
async function dropFolder(page: Page) {
  await page.evaluate(() => {
    const files = [
      { name: 'a.txt', file: (resolve: (file: File) => void) => resolve(new File(['a'], 'a.txt')) },
      { name: 'b.txt', file: (_: unknown, reject: (error: Error) => void) => reject(new DOMException('', 'NotReadableError')) },
    ]
    const createReader = () => {
      const parts = [files, []]
      return { readEntries: (resolve: (part: unknown[]) => void) => resolve(parts.shift()!) }
    }
    const folder = { name: 'bad', isDirectory: true, createReader }
    const event = new Event('drop', { bubbles: true, cancelable: true })
    const items = [{ kind: 'file', webkitGetAsEntry: () => folder }]
    document.body.dispatchEvent(Object.assign(event, { dataTransfer: { types: ['Files'], items } }))
  })
}

for (const place of ['on the start screen', 'in an open folder']) {
  test(`keeps the other files when one can’t be read, dropped ${place}`, async ({ page }) => {
    await page.goto('./')
    if (place === 'in an open folder') await openFiles(page, testFile('one.txt', '1'), testFile('two.txt', '2'))
    if (place === 'in an open folder') await expect(page.getByRole('button', { name: 'one.txt', exact: true })).toBeVisible()
    await dropFolder(page)
    await expect(page.getByText('Finished, but not everything worked. Check the items below.')).toBeVisible()
    await expect(page.getByText('bad/b.txt: ')).toBeVisible()
    await page.getByRole('button', { name: 'bad', exact: true }).click()
    await expect(page.getByRole('button', { name: 'a.txt', exact: true })).toBeVisible()
  })
}
