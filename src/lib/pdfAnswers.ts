import type { PDFDocument, PDFField } from 'pdf-lib'
import type { Library } from './pdf'

/** Whether a field has an answer in text. A password must not become readable. */
function hasTextAnswer(lib: Library, field: PDFField) {
  if (field instanceof lib.PDFTextField) return !field.isPassword() && !!field.getText()
  return (field instanceof lib.PDFDropdown || field instanceof lib.PDFOptionList) && field.getSelected().length > 0
}

/**
 * Draws the answers in a form. Some programs leave that to the reader, with a setting for the whole
 * form. That setting is lost when only the pages are copied, and then the answers would be invisible.
 */
export async function drawAnswers(lib: Library, doc: PDFDocument) {
  const settings = doc.catalog.AcroForm()
  if (!settings) return
  const drawAll = settings.lookup(lib.PDFName.of('NeedAppearances')) === lib.PDFBool.True
  const form = doc.getForm()
  for (const field of form.getFields()) {
    try {
      if (!hasTextAnswer(lib, field) || !(drawAll || field.needsAppearancesUpdate())) continue
      field.defaultUpdateAppearances(form.getDefaultFont())
    } catch {
      // The built-in font only has Western European characters. The field stays as it was.
    }
  }
  await doc.flush()
}
