import type { Page } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { chooseAction, expect, openFiles, test, testFile } from './fixtures'

/** Remembers everything that hidden live regions say from now on. */
async function listen(page: Page) {
  await page.evaluate(() => {
    const said: string[] = []
    Object.assign(window, { said })
    new MutationObserver((changes) => {
      for (const { target } of changes) {
        const element = target instanceof Element ? target : target.parentElement
        const text = element?.closest('.visually-hidden[role=status]')?.textContent
        if (text) said.push(text)
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  return {
    /** Checks what was said since the last time, and that nothing was said twice. */
    async heard(...texts: string[]) {
      const said = () => page.evaluate(() => (window as unknown as { said: string[] }).said)
      await expect.poll(said).toEqual(texts)
      await page.evaluate(() => void (window as unknown as { said: string[] }).said.splice(0))
    },
  }
}

const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click()

async function openPdf(page: Page) {
  const document = await PDFDocument.create()
  for (let count = 0; count < 4; count++) document.addPage([200, 200])
  await page.goto('./')
  await openFiles(page, testFile('four.pdf', await document.save()))
  await expect(page.getByRole('status').filter({ hasText: 'four.pdf opened' })).toBeAttached()
  await press(page, 'Edit pages')
  await press(page, 'Page 2')
}

test('tells what happened to the pages of a PDF, and what each page was', async ({ page }) => {
  await openPdf(page)
  const { heard } = await listen(page)
  await press(page, 'Rotate right')
  await heard('Page 2 turned right.')
  await press(page, 'Rotate right')
  await heard('Page 2 turned right.')
  await press(page, 'Move later')
  await heard('Now at place 3 of 4.')
  await expect(page.getByRole('list', { name: 'Pages' }).getByRole('button', { name: 'Page 3, was page 2, turned', exact: true })).toBeVisible()
  await expect(page.getByRole('img', { name: /^Page/ })).toHaveCount(0)

  await press(page, 'Page 4')
  await press(page, 'Move earlier')
  await heard('The first of 2 pages is now at place 2 of 4.')
  await press(page, 'Delete pages')
  await heard('Deleted 2 pages, 2 left.')
})

test('tells where a text is once the arrow keys stop', async ({ page }) => {
  await openPdf(page)
  await press(page, 'Text, signature: Add text or signature, or black out')
  await press(page, 'Add text')
  const { heard } = await listen(page)
  await page.getByRole('button', { name: 'Text: Text' }).focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowDown')
  await heard('12% from the left, 11% from the top.')
})

test('tells the result of turning, cropping and resizing a picture', async ({ page }) => {
  await page.goto('./')
  const data = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 60, height: 40 })
    canvas.getContext('2d')!.fillRect(0, 0, 60, 40)
    return canvas.toDataURL('image/png').split(',')[1]!
  })
  await openFiles(page, testFile('photo.png', Buffer.from(data, 'base64')))
  await expect(page.getByRole('img', { name: 'photo.png' })).toHaveJSProperty('naturalWidth', 60)
  await expect(page.getByRole('status').filter({ hasText: 'photo.png opened' })).toBeAttached()
  const { heard } = await listen(page)
  await press(page, 'Rotate left')
  await heard('Turned left.')
  await press(page, 'Crop')
  await page.getByRole('spinbutton', { name: 'Height' }).fill('30')
  await press(page, 'Apply')
  await heard('Cropped to 40 by 30 pixels.')
  await press(page, 'Resize')
  await page.getByRole('spinbutton', { name: 'Width' }).fill('20')
  await press(page, 'Apply')
  await heard('Resized to 20 by 15 pixels.')
})

test('tells the new place of a file to combine', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('a.png', 'a'), testFile('b.png', 'b'))
  await page.getByRole('checkbox', { name: 'Select all' }).check()
  await expect(page.getByRole('status').filter({ hasText: '2 selected' })).toBeAttached()
  await chooseAction(page, 'Create PDF')
  const { heard } = await listen(page)
  await page.getByRole('dialog').getByRole('listitem').first().getByRole('button').click()
  await press(page, 'Move later')
  await heard('a.png is now at place 2 of 2.')
  await press(page, 'Rotate right')
  await heard('a.png turned right.')
})

test('tells once what is selected, shown and opened', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, ...['a.txt', 'b.txt', 'c.txt', 'notes.txt'].map((name) => testFile(name, name)))
  await press(page, 'Name')
  const row = (name: string) => page.getByRole('button', { name, exact: true })
  await row('a.txt').focus()
  const { heard } = await listen(page)
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Shift+ArrowDown')
  await heard('3 selected')
  await expect(row('c.txt')).toHaveAccessibleDescription('Selected 5 B')
  await page.keyboard.press('ControlOrMeta+a')
  await heard('4 selected')
  await page.keyboard.press('Escape')
  await heard('0 selected')
  await expect(row('c.txt')).toHaveAccessibleDescription('5 B')

  const search = page.getByRole('searchbox')
  await search.pressSequentially('no')
  await heard('1 of 4 shown')
  await search.pressSequentially('zz')
  await heard('No names here contain “nozz”.')
  await search.fill('')
  await row('notes.txt').press('Enter')
  await heard('notes.txt opened')
  await page.getByRole('textbox', { name: 'Contents of notes.txt' }).fill('new')
  await press(page, 'Save')
  await expect(page.getByText('Saved notes.txt in the working copy.')).toBeVisible()
  await heard()
})

test('a job with many files gives only its result', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('a.txt', 'a'), testFile('b.txt', 'b'))
  // What a live region says, without the parts that are turned off.
  await page.evaluate(() => {
    const said = new Set<string>()
    Object.assign(window, { said })
    new MutationObserver((changes) => {
      for (const { target } of changes) {
        const element = target instanceof Element ? target : target.parentElement
        const region = element?.closest('[aria-live], [role=status]')
        const live = region?.cloneNode(true) as Element | undefined
        if (region?.getAttribute('aria-live') === 'off' || !live) continue
        for (const quiet of live.querySelectorAll('[aria-live=off]')) quiet.remove()
        if (live.textContent!.trim()) said.add(live.textContent!.trim())
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  const chooser = page.waitForEvent('filechooser')
  await press(page, 'Add files')
  await (await chooser).setFiles(Array.from({ length: 150 }, (_, index) => testFile(`new${index}.txt`, 'text')))
  await expect(page.getByText(/^Added 150/)).toBeVisible()
  const said = await page.evaluate(() => [...(window as unknown as { said: Set<string> }).said])
  expect(said.length).toBeLessThan(4)
  expect(said.join()).toContain('Added 150')
})
