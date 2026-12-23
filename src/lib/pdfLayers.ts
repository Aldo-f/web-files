import type { PDFArray, PDFDict, PDFDocument, PDFObject } from 'pdf-lib'
import type { Library } from './pdf'
import { itemsOf, reachable, replaceItems } from './pdfCleanup'

const LISTS = ['ON', 'OFF', 'Order', 'RBGroups', 'Locked', 'AS']

function layersOf(lib: Library, doc: PDFDocument) {
  const layers = doc.catalog.lookup(lib.PDFName.of('OCProperties'))
  return layers instanceof lib.PDFDict ? layers : undefined
}

function settingsOf(lib: Library, layers: PDFDict) {
  const settings = layers.lookup(lib.PDFName.of('D'))
  return settings instanceof lib.PDFDict ? settings : undefined
}

/** A file can also say that every layer is off, except some. */
function hiddenIn(lib: Library, layers: PDFDict, settings: PDFDict): PDFObject[] {
  if (settings.lookup(lib.PDFName.of('BaseState')) !== lib.PDFName.of('OFF')) return itemsOf(lib, settings, 'OFF')
  const shown = new Set(itemsOf(lib, settings, 'ON'))
  return itemsOf(lib, layers, 'OCGs').filter((layer) => !shown.has(layer))
}

function listIn(lib: Library, dict: PDFDict, key: string): PDFArray {
  const name = lib.PDFName.of(key)
  if (!dict.has(name)) dict.set(name, dict.context.obj([]))
  return dict.lookup(name, lib.PDFArray)
}

/** Adds the layers of another PDF. Without this list every layer is shown, also the hidden ones. */
export function addLayers(lib: Library, target: PDFDocument, source: PDFDocument, copy: (object: PDFDict) => PDFDict) {
  const original = layersOf(lib, source)
  if (!original) return
  const added = copy(original)
  const { catalog, context } = target
  if (!layersOf(lib, target)) catalog.set(lib.PDFName.of('OCProperties'), context.obj({ OCGs: [], D: {} }))
  const layers = layersOf(lib, target)!
  const append = (dict: PDFDict, key: string, items: PDFObject[]) => {
    const list = listIn(lib, dict, key)
    for (const item of items) list.push(item)
  }
  append(layers, 'OCGs', itemsOf(lib, added, 'OCGs'))
  const settings = settingsOf(lib, added)
  if (!settings) return
  for (const key of LISTS) {
    const items = key === 'OFF' ? hiddenIn(lib, added, settings) : itemsOf(lib, settings, key)
    append(settingsOf(lib, layers)!, key, items)
  }
}

/** Removes layers that no page uses, because their names can tell something about the other pages. */
export function removeUnusedLayers(lib: Library, doc: PDFDocument) {
  const layers = layersOf(lib, doc)
  if (!layers) return
  const used = reachable(lib, doc.context, [doc.catalog.get(lib.PDFName.of('Pages'))])
  const all = new Set(itemsOf(lib, layers, 'OCGs'))
  const clean = (list: PDFArray) => {
    const left = list.asArray().filter((item) => {
      const inner = doc.context.lookup(item)
      if (inner instanceof lib.PDFDict && !all.has(item)) visit(inner)
      if (!(inner instanceof lib.PDFArray)) return !all.has(item) || used.has(item as never)
      clean(inner)
      return inner.asArray().some((part) => !(part instanceof lib.PDFString || part instanceof lib.PDFHexString))
    })
    replaceItems(list, left)
  }
  const visit = (dict: PDFDict) => {
    for (const [, value] of dict.entries()) {
      const found = doc.context.lookup(value)
      if (found instanceof lib.PDFArray) clean(found)
      if (found instanceof lib.PDFDict) visit(found)
    }
  }
  layers.delete(lib.PDFName.of('Configs'))
  visit(layers)
}
