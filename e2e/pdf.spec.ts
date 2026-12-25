import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { PDFDocument, PDFName } from 'pdf-lib'
import { chooseAction, expect, openFiles, test, testFile } from './fixtures'

const makePdf = async (count: number) => {
  const document = await PDFDocument.create()
  for (let page = 1; page <= count; page++) document.addPage([200, 200]).drawText(`Page ${page}`)
  return document
}

/** Damages the start of the third of six pages, so libraries can't find it. */
async function pdfWithDamagedPage() {
  const bytes = await (await makePdf(6)).save({ useObjectStreams: false })
  const document = await PDFDocument.load(bytes)
  const text = Buffer.from(bytes).toString('latin1')
  const damaged = text.replace(`\n${document.getPage(2).ref.objectNumber} 0 obj`, (start) => 'x'.repeat(start.length))
  return testFile('midbad.pdf', Buffer.from(damaged, 'latin1'))
}

async function downloadOpened(page: Page) {
  const download = page.waitForEvent('download')
  await page.locator('section').getByRole('button', { name: 'Download', exact: true }).click()
  return readFile(await (await download).path())
}

test.beforeEach(async ({ page }) => {
  await page.goto('./')
})

test('does not edit a damaged PDF that would lose pages', async ({ page }) => {
  await openFiles(page, await pdfWithDamagedPage())
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await expect(page.getByText('This PDF may be damaged, so it can’t be changed here.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0)
})

test('asks before it combines a damaged PDF', async ({ page }) => {
  await openFiles(page, await pdfWithDamagedPage(), testFile('good.pdf', await (await makePdf(1)).save()))
  const combine = async () => {
    for (const name of ['midbad.pdf', 'good.pdf']) await page.getByRole('checkbox', { name }).check()
    await page.getByRole('button', { name: 'Combine PDFs' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Combine PDFs' }).click()
    await expect(page.getByText('Only 5 of 6 pages can be read. The others will be missing.')).toBeVisible()
  }
  await combine()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByText('This PDF may be damaged, so it can’t be changed here.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Combined.pdf', exact: true })).toHaveCount(0)
  await combine()
  await page.getByRole('button', { name: 'Continue anyway' }).click()
  await expect(page.getByRole('button', { name: 'Combined.pdf Not downloaded', exact: true })).toBeVisible()
})

test('says which attached files come along when combining', async ({ page }) => {
  const invoice = async (count: number) => {
    const document = await makePdf(1)
    for (let index = 1; index <= count; index++) await document.attach(Buffer.from('<x/>'), `data${index}.xml`)
    return document.save()
  }
  const combine = async (...names: string[]) => {
    // The PDF of the previous time is selected.
    const clear = page.getByRole('button', { name: 'Clear selection' })
    if (await clear.isVisible()) await clear.click()
    for (const name of ['one.pdf', 'many.pdf', 'plain.pdf', 'plain2.pdf']) {
      await page.getByRole('checkbox', { name }).setChecked(names.includes(name))
    }
    // Next to the PDF of the previous time there is no room for every action.
    await chooseAction(page, 'Combine PDFs')
    await page.getByRole('dialog').getByRole('button', { name: /^(Combine PDFs|Create PDF)$/ }).click()
  }
  await openFiles(
    page,
    testFile('one.pdf', await invoice(1)),
    testFile('many.pdf', await invoice(4)),
    testFile('plain.pdf', await invoice(0)),
    testFile('plain2.pdf', await invoice(0)),
  )
  await combine('one.pdf', 'plain.pdf')
  await expect(page.locator('.toast.done p')).toHaveText(
    'Created Combined.pdf. It also contains files that were attached to the originals: data1.xml.',
  )
  await combine('many.pdf', 'plain.pdf')
  await expect(page.locator('.toast')).toContainText('It also contains 4 files that were attached to the originals.')
  await combine('plain.pdf', 'plain2.pdf')
  await expect(page.locator('.toast.done p')).toHaveText('Created Combined (3).pdf.')
})

test('shows hidden details of a PDF, and removes them when saving', async ({ page }) => {
  const document = await makePdf(2)
  document.setAuthor('Somebody')
  await document.attach(Buffer.from('invoice'), 'invoice.xml')
  await openFiles(page, testFile('report.pdf', Buffer.from(await document.save())))
  await page.getByRole('button', { name: 'Edit pages' }).click()
  const details = page.getByText(/^Details in this file: author, .*1 attachment$/)
  const remove = page.getByRole('button', { name: 'Remove details' })
  const save = page.locator('section').getByRole('button', { name: 'Save', exact: true })
  await expect(details).toBeVisible()
  await remove.click()
  await expect(page.getByText('The details are removed when you save.')).toBeVisible()
  await page.getByRole('button', { name: 'Undo all changes' }).click()
  await expect(details).toBeVisible()
  await expect(save).toBeDisabled()
  await remove.press('Enter')
  await expect(remove).toBeFocused()
  await save.click()
  await expect(page.getByRole('button', { name: 'Edit pages' })).toBeVisible()
  const saved = await PDFDocument.load(await downloadOpened(page), { updateMetadata: false })
  expect(saved.getPageCount()).toBe(2)
  expect(saved.getAuthor()).toBeUndefined()
  expect(String(saved.catalog.lookup(PDFName.of('Names')))).not.toContain('EmbeddedFiles')
})

test('edits a PDF with a wrong list of positions', async ({ page }) => {
  const text = Buffer.from(await (await makePdf(3)).save({ useObjectStreams: false })).toString('latin1')
  const repaired = Buffer.from(text.replace(/startxref\n\d+/, 'startxref\n9'), 'latin1')
  await openFiles(page, testFile('repaired.pdf', repaired))
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await expect(page.locator('canvas')).toHaveCount(3)
})

test('selects all pages or a range', async ({ page }) => {
  await openFiles(page, testFile('long.pdf', await (await makePdf(12)).save()))
  await page.getByRole('button', { name: 'Edit pages' }).click()
  const pageButton = (number: number) => page.getByRole('button', { name: `Page ${number}`, exact: true })
  const isSelected = async (...numbers: number[]) => {
    const pressed = await page.locator('.pages button').evaluateAll((buttons) =>
      buttons.flatMap((button, index) => (button.getAttribute('aria-pressed') === 'true' ? [index + 1] : [])),
    )
    expect(pressed).toEqual(numbers)
  }
  await pageButton(2).click()
  await pageButton(6).click({ modifiers: ['Shift'] })
  await isSelected(2, 3, 4, 5, 6)
  await expect(page.locator('[aria-live=polite]', { hasText: '5 pages selected' })).toBeVisible()
  // A shorter range replaces the first one, and other pages stay selected.
  await pageButton(4).click({ modifiers: ['Shift'] })
  await isSelected(2, 3, 4)
  await pageButton(8).click()
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('Shift+ArrowRight')
  await isSelected(2, 3, 4, 8, 9, 10)
  await page.keyboard.press('Shift+ArrowLeft')
  await isSelected(2, 3, 4, 8, 9)
  await expect(pageButton(9)).toBeFocused()
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Shift+ArrowDown')
  await isSelected(2, 3, 4, 8, 9, 10, 11, 12)

  await page.getByRole('button', { name: 'Clear selection' }).click()
  await isSelected()
  await pageButton(3).focus()
  await page.keyboard.press('Control+a')
  await expect(page.getByText('12 pages selected')).toBeVisible()
  await page.getByRole('button', { name: 'Clear selection' }).click()

  await page.getByRole('button', { name: 'Select all' }).click()
  await page.getByRole('button', { name: 'Rotate right' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.toast')).toBeVisible()
  const saved = await PDFDocument.load(await downloadOpened(page))
  expect(saved.getPages().map((item) => item.getRotation().angle)).toEqual(Array(12).fill(90))
})

test('suggests a short name for many separate pages', async ({ page }) => {
  await openFiles(page, testFile('long.pdf', await (await makePdf(60)).save()))
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await page.getByRole('button', { name: 'Save pages as a new PDF' }).click()
  const suggest = async (range: string) => {
    await page.getByRole('textbox', { name: 'Pages, such as' }).fill(range)
    await page.locator('.extract').getByRole('button', { name: 'Save' }).click()
    return page.getByRole('dialog').getByRole('textbox')
  }
  await expect(await suggest('1-3, 5')).toHaveValue('long - pages 1-3, 5.pdf')
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  const odd = Array.from({ length: 30 }, (_, index) => index * 2 + 1).join(', ')
  await expect(await suggest(odd)).toHaveValue('long - 30 pages.pdf')
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await expect(page.locator('.toast.done p')).toHaveText('Created long - 30 pages.pdf.')
})

test('only draws the pages that are in view', async ({ page }) => {
  await openFiles(page, testFile('long.pdf', await (await makePdf(80)).save()))
  await page.getByRole('button', { name: 'Edit pages' }).click()
  const pages = page.locator('.pages')
  /** The pages of which the text is drawn. */
  const drawn = () =>
    page.locator('.pages canvas').evaluateAll((canvases) =>
      (canvases as HTMLCanvasElement[]).flatMap((canvas, index) => {
        if (!canvas.width) return []
        const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
        return data.some((value, place) => place % 4 === 3 && value > 0 && data[place - 1]! < 100) ? [index + 1] : []
      }),
    )
  await expect.poll(drawn).toContain(1)
  await pages.evaluate((list) => (list.scrollTop = list.scrollHeight))
  await expect.poll(drawn).toContain(80)
  await expect.poll(drawn).toContain(78)
  expect(await drawn()).not.toContain(40)

  // Pages out of view are drawn in their new position later.
  await page.getByRole('button', { name: 'Select all' }).click()
  await page.getByRole('button', { name: 'Rotate right' }).click()
  const textAtTopLeft = (number: number) =>
    page.locator('.pages canvas').nth(number - 1).evaluate((canvas: HTMLCanvasElement) => {
      const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width / 2, canvas.height / 2)
      return data.some((value, place) => place % 4 === 3 && value > 0 && data[place - 1]! < 100)
    })
  await expect.poll(() => textAtTopLeft(80)).toBe(true)
  await pages.evaluate((list) => (list.scrollTop = 0))
  await expect.poll(() => textAtTopLeft(1)).toBe(true)
})

test('puts a photo in a PDF without its details, and with the same pixels', async ({ page }) => {
  const picture = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(64, 32)
    const context = canvas.getContext('2d')!
    context.fillStyle = 'teal'
    context.fillRect(8, 8, 30, 20)
    const blob = await canvas.convertToBlob({ type: 'image/jpeg' })
    return [...new Uint8Array(await blob.arrayBuffer())]
  })
  const details = Buffer.from('Exif\0\0MM\0*GPS 50.85 4.35', 'latin1')
  const photo = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, details.length + 2]), details, Buffer.from(picture.slice(2)), Buffer.from('VIDEO'),
  ])
  await openFiles(page, testFile('photo.jpg', photo))
  await page.getByRole('checkbox', { name: 'photo.jpg' }).check()
  // Next to the opened photo there is no room for every action.
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('button', { name: 'Create PDF' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Create PDF' }).click()
  await page.getByRole('button', { name: 'photo.pdf Not downloaded', exact: true }).click()
  const saved = Buffer.from(await downloadOpened(page)).toString('latin1')
  expect(saved).not.toContain('GPS')
  expect(saved).not.toContain('VIDEO')
  const from = saved.indexOf('\xff\xd8')
  const found = [...Buffer.from(saved.slice(from, saved.indexOf('\xff\xd9', from) + 2), 'latin1')]
  const same = await page.evaluate(async (files) => {
    const pixels = async (bytes: number[]) => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(bytes)]))
      const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!
      context.drawImage(image, 0, 0)
      return context.getImageData(0, 0, image.width, image.height).data.join()
    }
    return (await pixels(files[0]!)) === (await pixels(files[1]!))
  }, [picture, found])
  expect(same).toBe(true)
})

test('keeps a page that is listed twice when the other one is deleted', async ({ page }) => {
  const document = await makePdf(3)
  const pages = document.catalog.Pages()
  pages.pushTreeNode(document.getPage(0).ref)
  pages.set(PDFName.of('Count'), document.context.obj(4))
  await openFiles(page, testFile('terms.pdf', await document.save({ addDefaultPage: false })))
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await page.getByRole('button', { name: 'Page 4' }).click()
  await page.getByRole('button', { name: 'Delete pages' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved terms.pdf in the working copy.')).toBeVisible()
  expect((await PDFDocument.load(await downloadOpened(page))).getPageCount()).toBe(3)
})

test('keeps focus when all pages are selected', async ({ page }) => {
  await openFiles(page, testFile('pages.pdf', await (await makePdf(3)).save()))
  await page.getByRole('button', { name: 'Edit pages' }).press('Enter')
  const all = page.getByRole('button', { name: 'Select all' })
  const clear = page.getByRole('button', { name: 'Clear selection' })
  await all.press('Enter')
  await expect(clear).toBeFocused()
  await clear.press('Enter')
  await expect(all).toBeFocused()
})

test('says that text on a page is not saved yet, with one way back', async ({ page }) => {
  const document = await PDFDocument.create()
  document.addPage([200, 200])
  await openFiles(page, testFile('one.pdf', await document.save()))
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await page.getByRole('button', { name: 'Page 1', exact: true }).click()
  await page.getByRole('button', { name: 'Add text or signature' }).click()
  const status = page.getByRole('status').filter({ hasText: 'Not saved yet' })
  await expect(page.getByRole('button', { name: 'Back to preview' })).toBeHidden()
  await expect(status).toHaveCount(0)
  await page.getByRole('button', { name: 'Add text', exact: true }).click()
  await page.getByRole('textbox', { name: 'Text' }).fill('Hello')
  await expect(status).toBeVisible()
  await expect(page.locator('section .button.primary')).toHaveCount(0)

  await page.getByRole('button', { name: 'Back to all pages' }).click()
  await expect(page.getByRole('button', { name: 'Back to preview' })).toBeVisible()
  await expect(status).toBeVisible()
  await expect(page.locator('section .button.primary')).toHaveText(['Save'])
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved one.pdf in the working copy.')).toBeVisible()
  await expect(status).toHaveCount(0)
})

test('puts a picture on an A4 page, or on one of its own size', async ({ page }) => {
  const picture = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(1600, 800)
    canvas.getContext('2d')!.fillRect(8, 8, 30, 20)
    return [...new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer())]
  })
  await openFiles(page, testFile('photo.png', Buffer.from(picture)))
  const create = async (size: string) => {
    // Afterwards only the new PDF is selected.
    for (const box of await page.getByRole('checkbox', { name: /^Select .*pdf/ }).all()) await box.uncheck()
    await page.getByRole('checkbox', { name: 'photo.png' }).check()
    await chooseAction(page, 'Create PDF')
    const dialog = page.getByRole('dialog')
    const choice = dialog.getByRole('combobox', { name: 'Page size for photos and pictures' })
    await expect(choice).toHaveValue('a4')
    await choice.selectOption(size)
    await dialog.getByRole('textbox', { name: 'Name' }).fill(`${size.slice(0, 2)}.pdf`)
    await dialog.getByRole('button', { name: 'Create PDF' }).click()
    await page.getByRole('button', { name: `${size.slice(0, 2)}.pdf Not downloaded`, exact: true }).click()
    const { width, height } = (await PDFDocument.load(await downloadOpened(page))).getPage(0).getSize()
    return [Math.round(width), Math.round(height)]
  }
  expect(await create('A4')).toEqual([842, 595])
  expect(await create('Same as the picture')).toEqual([1200, 600])
})

test('orders, turns and leaves out pictures without dragging', async ({ page }) => {
  const pictures = await page.evaluate(async () => {
    const files = []
    for (const [name, width, day] of [['IMG_1.png', 1100, 3], ['IMG_2.png', 1200, 1], ['IMG_3.png', 1300, 2]] as const) {
      const canvas = new OffscreenCanvas(width, 800)
      canvas.getContext('2d')!.fillRect(8, 8, 30, 20)
      files.push({ name, day, bytes: [...new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer())] })
    }
    return files
  })
  await page.evaluate((files) => {
    const dropped = new DataTransfer()
    for (const { name, day, bytes } of files) {
      dropped.items.add(new File([Uint8Array.from(bytes)], name, { lastModified: Date.UTC(2026, 0, day) }))
    }
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!
    input.files = dropped.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }, pictures)
  await page.getByRole('checkbox', { name: 'Select all' }).check()
  await chooseAction(page, 'Create PDF')
  const dialog = page.getByRole('dialog')
  const cards = dialog.getByRole('listitem')
  await expect(cards).toHaveText([/IMG_1/, /IMG_2/, /IMG_3/])
  await dialog.getByRole('button', { name: 'Changed' }).click()
  await expect(cards).toHaveText([/IMG_2/, /IMG_3/, /IMG_1/])
  await dialog.getByRole('button', { name: 'Reverse the order' }).click()
  await expect(cards).toHaveText([/IMG_1/, /IMG_3/, /IMG_2/])

  // The arrow keys go to another card, and with Alt they move it.
  await cards.first().getByRole('button').focus()
  await page.keyboard.press('Alt+ArrowRight')
  await expect(cards).toHaveText([/IMG_3/, /IMG_1/, /IMG_2/])
  await expect(cards.nth(1).getByRole('button')).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(cards.first().getByRole('button')).toBeFocused()
  await page.keyboard.press('Enter')
  await dialog.getByRole('button', { name: 'Leave out' }).click()
  await expect(cards).toHaveText([/IMG_1/, /IMG_2/])
  await expect(cards.first().getByRole('button')).toBeFocused()
  await page.keyboard.press('Enter')
  await dialog.getByRole('button', { name: 'Rotate right' }).click()

  await dialog.getByRole('combobox').selectOption('Same as the picture')
  await dialog.getByRole('button', { name: 'Create PDF' }).click()
  // The new PDF opens by itself.
  await expect(page.getByRole('heading', { name: 'Combined.pdf' })).toBeVisible()
  const pages = (await PDFDocument.load(await downloadOpened(page))).getPages()
  expect(pages.map((one) => [Math.round(one.getWidth()), one.getRotation().angle])).toEqual([[825, 90], [900, 0]])
})

test('only draws the pictures to combine that are in view', async ({ page }) => {
  const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  await openFiles(page, ...Array.from({ length: 100 }, (_, index) => testFile(`photo ${index + 1}.png`, picture)))
  await page.getByRole('checkbox', { name: 'Select all' }).check()
  await chooseAction(page, 'Create PDF')
  const cards = page.getByRole('dialog').getByRole('listitem')
  const drawn = () => cards.locator('canvas').evaluateAll((all) => all.filter((canvas) => canvas.checkVisibility()).length)
  await expect(cards.first().locator('canvas')).toBeVisible()
  expect(await drawn()).toBeLessThan(60)
  await cards.last().scrollIntoViewIfNeeded()
  // Firefox can take 5 seconds for this on a busy computer.
  await expect(cards.last().locator('canvas')).toBeVisible({ timeout: 15_000 })
})

test('shows the button to make a PDF without scrolling on a low window', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await openFiles(page, ...Array.from({ length: 100 }, (_, index) => testFile(`photo ${index + 1}.png`, '')))
  await page.getByRole('checkbox', { name: 'Select all' }).check()
  await chooseAction(page, 'Create PDF')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('button', { name: 'Create PDF' })).toBeInViewport({ ratio: 1 })
  // A number of three digits stays on one line.
  const heights = await dialog.locator('.number').evaluateAll((all) =>
    all.map((number) => {
      const text = document.createRange()
      text.selectNodeContents(number)
      return text.getBoundingClientRect().height
    }),
  )
  expect(heights[99]).toBe(heights[0])
})
