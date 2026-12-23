import { PDFBool, PDFDocument, PDFName, type PDFForm } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { combine, extractPages } from '../pdf'

const source = (file: File) => ({ name: file.name, read: async () => file })
const NEED = PDFName.of('NeedAppearances')

/** A form of which the answers are filled in, but not drawn. */
async function makeForm(fill: (form: PDFForm, doc: PDFDocument) => void, leftToReader = true) {
  const doc = await PDFDocument.create()
  doc.addPage([300, 300])
  const form = doc.getForm()
  fill(form, doc)
  for (const field of form.getFields()) {
    for (const widget of field.acroField.getWidgets()) widget.dict.delete(PDFName.of('AP'))
  }
  if (leftToReader) form.acroForm.dict.set(NEED, PDFBool.True)
  const bytes = await doc.save({ updateFieldAppearances: false })
  return new File([bytes as Uint8Array<ArrayBuffer>], 'form.pdf')
}

/** The text that the other library draws for each field. */
async function drawn(file: File) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({ data: await file.arrayBuffer(), verbosity: 0 })
  const page = await (await task.promise).getPage(1)
  const { argsArray } = await page.getOperatorList()
  const text = JSON.stringify(argsArray, (key, value) => (value instanceof Map ? [...value] : value))
  await task.destroy()
  return [...text.matchAll(/"unicode":"(.*?)"/g)].map(([, letter]) => letter).join('')
}

const position = (y: number) => ({ x: 20, y, width: 200, height: 20 })

function fillTwo(form: PDFForm, doc: PDFDocument) {
  const page = doc.getPage(0)
  const name = form.createTextField('name')
  name.setText('Answer')
  name.addToPage(page, position(200))
  const city = form.createDropdown('city')
  city.setOptions(['Ghent', 'Lier'])
  city.select('Lier')
  city.addToPage(page, position(150))
}

describe('answers that are not drawn', () => {
  it.each([true, false])('are still visible in a new PDF, when the form says so: %s', async (leftToReader) => {
    const file = await makeForm(fillTwo, leftToReader)
    expect(await drawn(await combine([source(file)], 'all.pdf'))).toBe('AnswerLier')
    if (leftToReader) expect(await drawn(await extractPages(file, 'a.pdf', [{ index: 0, turn: 0 }]))).toBe('AnswerLier')
  })

  it('do not stop combining when the font does not have the characters', async () => {
    const file = await makeForm((form, doc) => {
      fillTwo(form, doc)
      form.createTextField('greek').addToPage(doc.getPage(0), position(100))
      form.getTextField('greek').setText('Ωμέγα')
    })
    expect(await drawn(await combine([source(file)], 'all.pdf'))).toContain('Answer')
  })

  it('stay hidden for a password', async () => {
    const file = await makeForm((form, doc) => {
      const field = form.createTextField('secret')
      field.enablePassword()
      field.setText('Hidden')
      field.addToPage(doc.getPage(0), position(200))
    })
    expect(await drawn(await combine([source(file)], 'all.pdf'))).not.toContain('Hidden')
  })
})
