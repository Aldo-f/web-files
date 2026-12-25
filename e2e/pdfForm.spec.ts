import { readFile } from 'node:fs/promises'
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { degrees, PDFDict, PDFDocument, PDFName, PDFString } from 'pdf-lib'
import { expect, openFiles, test, testFile } from './fixtures'

const makePdf = async (count: number) => {
  const document = await PDFDocument.create()
  for (let page = 1; page <= count; page++) document.addPage([200, 200]).drawText(`Page ${page}`)
  return document
}

/** A form with every kind of field. The second page is turned. */
async function makeForm() {
  const document = await makePdf(2)
  const form = document.getForm()
  const [first, second] = document.getPages()
  const place = (row: number) => ({ x: 20, y: 170 - row * 30, width: 100, height: 20 })
  const name = form.createTextField('person.name')
  name.addToPage(first!, place(1))
  name.acroField.getWidgets()[0]!.dict.set(PDFName.of('TU'), PDFString.of('Your name'))
  form.createCheckBox('agree').addToPage(first!, { ...place(2), width: 20 })
  const size = form.createRadioGroup('size')
  size.addOptionToPage('small', first!, { ...place(3), width: 20 })
  size.addOptionToPage('large', first!, { ...place(3), x: 60, width: 20 })
  const country = form.createDropdown('country')
  country.addOptions(['Belgium', 'France'])
  country.addToPage(first!, place(4))
  const days = form.createOptionList('days')
  days.addOptions(['Monday', 'Tuesday'])
  days.addToPage(second!, { ...place(3), height: 60 })
  second!.setRotation(degrees(90))
  form.createTextField('notes').addToPage(second!, place(5))
  return document
}

async function downloadOpened(page: Page) {
  const download = page.waitForEvent('download')
  await page.locator('section').getByRole('button', { name: 'Download', exact: true }).click()
  return readFile(await (await download).path())
}

test.beforeEach(async ({ page }) => {
  await page.goto('./')
})

const saveButton = (page: Page) => page.getByRole('button', { name: 'Save', exact: true })

test('fills in a form and downloads it', async ({ page }) => {
  await openFiles(page, testFile('form.pdf', await (await makeForm()).save()))
  await expect(saveButton(page)).toBeDisabled()
  await page.getByRole('textbox', { name: 'Your name' }).fill('Jan Voorbeeld \u0141')
  await page.keyboard.press('Tab')
  await expect(page.getByRole('checkbox', { name: 'agree' })).toBeFocused()
  await page.keyboard.press('Space')
  await page.getByRole('radio', { name: /^size: / }).nth(1).check()
  await page.getByRole('combobox', { name: 'country' }).selectOption('France')
  await page.getByRole('listbox', { name: 'days' }).selectOption('Tuesday')
  await page.getByRole('textbox', { name: 'notes' }).fill('On its side')
  await saveButton(page).click()
  await expect(page.getByText('Saved form.pdf in the working copy.')).toBeVisible()

  const form = (await PDFDocument.load(await downloadOpened(page))).getForm()
  expect(form.getTextField('person.name').getText()).toBe('Jan Voorbeeld \u0141')
  expect(form.getCheckBox('agree').isChecked()).toBe(true)
  expect(form.getRadioGroup('size').getSelected()).toBe('large')
  expect(form.getDropdown('country').getSelected()).toEqual(['France'])
  expect(form.getOptionList('days').getSelected()).toEqual(['Tuesday'])
  expect(form.getTextField('notes').getText()).toBe('On its side')
  await expect(page.getByRole('textbox', { name: 'Your name' })).toHaveValue('Jan Voorbeeld \u0141')
})

test('shows what was filled in on the page itself', async ({ page }) => {
  await openFiles(page, testFile('form.pdf', await (await makeForm()).save()))
  await page.getByRole('textbox', { name: 'Your name' }).fill('MMMMMMMM')
  await saveButton(page).click()
  await expect(page.getByText('Saved form.pdf in the working copy.')).toBeVisible()
  await page.getByRole('button', { name: 'Edit pages' }).click()
  const canvas = page.getByRole('button', { name: 'Page 1', exact: true }).locator('canvas')
  // The inside of the name field, away from its border.
  const countDark = () =>
    canvas.evaluate((element: HTMLCanvasElement) => {
      const { data } = element.getContext('2d')!.getImageData(35, 62, 90, 16)
      return data.filter((value, index) => index % 4 === 0 && value < 100).length
    })
  await expect.poll(countDark).toBeGreaterThan(50)
})

test('keeps Edit pages under the pointer when the form appears', async ({ page }) => {
  await openFiles(page, testFile('form.pdf', await (await makeForm()).save()))
  await page.getByRole('button', { name: 'Edit pages' }).hover()
  await page.mouse.down()
  await expect(page.getByRole('textbox', { name: 'Your name' })).toBeVisible()
  await page.mouse.up()
  await expect(page.getByRole('button', { name: 'Rotate right' })).toBeVisible()
})

test('asks before it closes a form that is not saved', async ({ page }) => {
  await openFiles(page, testFile('form.pdf', await (await makeForm()).save()))
  await page.getByRole('textbox', { name: 'Your name' }).fill('Jan')
  await page.getByRole('button', { name: 'Close file' }).click()
  await page.getByRole('button', { name: 'Keep editing' }).click()
  await expect(page.getByRole('textbox', { name: 'Your name' })).toHaveValue('Jan')
})

test('has a form without accessibility errors', async ({ page }) => {
  await openFiles(page, testFile('form.pdf', await (await makeForm()).save()))
  await expect(page.getByRole('textbox', { name: 'notes' })).toBeVisible()
  const { violations } = await new AxeBuilder({ page }).analyze()
  expect(violations.map(({ id, nodes }) => [id, nodes.map(({ html }) => html)])).toEqual([])
})

test('asks before it saves a signed form', async ({ page }) => {
  const document = await makeForm()
  document.context.register(document.context.obj({ Type: 'Sig', ByteRange: [0, 1, 2, 3] }))
  await openFiles(page, testFile('form.pdf', await document.save()))
  await page.getByRole('textbox', { name: 'Your name' }).fill('Jan')
  await saveButton(page).click()
  await expect(page.getByText('This PDF has a digital signature')).toBeVisible()
})

test('tells what can not be done with a PDF', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'pdfViewerEnabled', { get: () => true }))
  await page.reload()
  const help = page.getByText('only saved with the download button inside the viewer')
  await openFiles(page, testFile('plain.pdf', await (await makePdf(1)).save()))
  await expect(help).toBeVisible()
  await expect(page.locator('iframe')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Fill in form' })).toHaveCount(0)

  const old = await PDFDocument.load(await (await makeForm()).save())
  old.catalog.lookup(PDFName.of('AcroForm'), PDFDict).set(PDFName.of('XFA'), old.context.register(old.context.stream('<xdp/>')))
  await openFiles(page, testFile('old.pdf', await old.save({ updateFieldAppearances: false })))
  await expect(page.getByText('This is an older kind of Adobe form')).toBeVisible()
  await expect(help).toBeVisible()

  const scripted = await makeForm()
  scripted.addJavaScript('start', 'app.alert("hello")')
  await openFiles(page, testFile('scripted.pdf', await scripted.save()))
  await expect(page.getByText('Calculations and checks in this form don\u2019t run here.')).toBeVisible()
  await page.getByRole('button', { name: 'Back to preview' }).click()
  await expect(help).toBeVisible()
  await page.getByRole('button', { name: 'Fill in form' }).click()
  await expect(page.getByRole('textbox', { name: 'Your name' })).toBeVisible()
})

test('keeps focus between the views of a PDF', async ({ page }) => {
  await openFiles(page, testFile('pages.pdf', await (await makePdf(3)).save()))
  await page.getByRole('button', { name: 'Edit pages' }).press('Enter')
  const back = page.getByRole('button', { name: 'Back to preview' })
  await expect(back).toBeFocused()
  await back.press('Enter')
  await expect(page.getByRole('button', { name: 'Edit pages' })).toBeFocused()
})
