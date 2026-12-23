import type { PDFDocumentProxy } from 'pdfjs-dist'
import { checkPdf } from './pdf'
import { hasAllPictures, openDocument } from './pdfPages'

export interface FormInfo {
  /** Adobe's older kind of form can't be filled in here. */
  kind: 'fields' | 'xfa'
  signed: boolean
}

/** Finding out opens the whole file a second time, so only for files that are not very large. */
const FORM_LIMIT = 50 * 1024 * 1024
const FIELD_TYPES = new Set(['text', 'checkbox', 'radiobutton', 'combobox', 'listbox'])

interface Field {
  type: string
  editable?: boolean
  hidden?: boolean
}

async function hasFields(doc: PDFDocumentProxy) {
  const groups = ((await doc.getFieldObjects()) ?? new Map()) as Map<string, Field[]>
  return [...groups.values()].flat().some(({ type, editable, hidden }) => FIELD_TYPES.has(type) && editable && !hidden)
}

/** Returns null when there is nothing to fill in, or when the file can't be changed here. */
export async function findForm(file: File): Promise<FormInfo | null> {
  if (file.size > FORM_LIMIT) return null
  const { doc, close } = await openDocument(file)
  try {
    const info = (await doc.getMetadata()).info as { IsXFAPresent?: boolean; EncryptFilterName?: string | null }
    if (info.IsXFAPresent) return { kind: 'xfa', signed: false }
    if (info.EncryptFilterName || !(await hasFields(doc))) return null
    return { kind: 'fields', signed: (await checkPdf(file)).signed }
  } finally {
    close()
  }
}

export interface PdfForm {
  count: number
  /** Has calculations or checks, which don't run here. */
  hasScripts: boolean
  /** The size of a page as it is shown, in points. */
  size(index: number): Promise<{ width: number; height: number }>
  /** Draws everything except the fields, with this width in pixels. Tells whether all pictures could be read. */
  draw(index: number, canvas: HTMLCanvasElement, width: number): Promise<boolean>
  /** Puts the fields of a page in this element. `unnamed` is read out for a field without a name. */
  addFields(index: number, layer: HTMLDivElement, unnamed: string): Promise<void>
  save(name: string): Promise<File>
  close(): void
}

interface FieldData {
  id: string
  subtype: string
  fieldType?: string
  fieldName?: string
  alternativeText?: string
  checkBox?: boolean
  radioButton?: boolean
  buttonValue?: string | null
  readOnly?: boolean
}

/** Text that can't be changed is part of the drawing. */
const isField = ({ subtype, fieldType, checkBox, radioButton, readOnly }: FieldData) =>
  subtype === 'Widget' && ((fieldType === 'Tx' && !readOnly) || fieldType === 'Ch' || !!checkBox || !!radioButton)

/** All choices of a group share a name, so those also need their own value. */
function labelOf({ alternativeText, fieldName, radioButton, buttonValue }: FieldData, unnamed: string) {
  const name = alternativeText || fieldName || unnamed
  return radioButton && buttonValue ? `${name}: ${buttonValue}` : name
}

function nameFields(layer: HTMLDivElement, fields: FieldData[], unnamed: string) {
  for (const field of fields) {
    const element = layer.querySelector(`[data-element-id="${field.id}"]`)
    element?.setAttribute('aria-label', labelOf(field, unnamed))
  }
}

export async function openForm(file: File): Promise<PdfForm> {
  const library = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const { doc, close } = await openDocument(file)
  const fieldObjects = (await doc.getFieldObjects()) as Map<string, object[]> | null

  const open = async (index: number) => {
    const page = await doc.getPage(index + 1)
    return { page, viewport: page.getViewport({ scale: 1 }) }
  }

  return {
    count: doc.numPages,
    hasScripts: await doc.hasJSActions(),
    size: async (index) => {
      const { width, height } = (await open(index)).viewport
      return { width, height }
    },
    draw: async (index, canvas, width) => {
      const { page, viewport } = await open(index)
      const scaled = page.getViewport({ scale: width / viewport.width })
      canvas.width = Math.max(1, Math.round(scaled.width))
      canvas.height = Math.max(1, Math.round(scaled.height))
      const annotationMode = library.AnnotationMode.ENABLE_FORMS
      await page.render({ canvas, viewport: scaled, annotationMode }).promise
      return hasAllPictures(page)
    },
    addFields: async (index, div, unnamed) => {
      const { page, viewport } = await open(index)
      const annotations = ((await page.getAnnotations()) as FieldData[]).filter(isField)
      const { annotationStorage } = doc
      // The parts that are missing are for links, comments and drawing, which are left out here.
      const layer = new library.AnnotationLayer({ div, page, viewport, annotationStorage, linkService: {} } as never)
      await layer.render({ annotations, viewport, fieldObjects, renderForms: true } as never)
      nameFields(div, annotations, unnamed)
    },
    save: async (name) => {
      const bytes = (await doc.saveDocument()) as Uint8Array<ArrayBuffer>
      return new File([bytes], name, { type: file.type })
    },
    close,
  }
}
