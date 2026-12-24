import type { PDFDict, PDFDocument, PDFObject, PDFPage } from 'pdf-lib'
import { loadLibrary, openPdf, quarterTurns, shownBox, type Library } from './pdf'
import type { Area } from './pdfBlackOut'
import { itemsOf, reachable } from './pdfCleanup'
import { tokensOf, usedNames } from './pdfResources'

type Matrix = [a: number, b: number, c: number, d: number, e: number, f: number]

/** A picture or drawing on a page. `area` is missing when it isn't known where it is. */
interface Placement {
  bytes: Uint8Array
  area?: Area
}

const WHOLE: Matrix = [1, 0, 0, 1, 0, 0]
/** Deeper drawings are damaged, or refer to themselves. */
const MAX_DEPTH = 12
const PAINTS = new Set(['S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'sh', 'Tj', 'TJ', "'", '"'])

const multiply = ([a, b, c, d, e, f]: Matrix, [A, B, C, D, E, F]: Matrix): Matrix => [
  a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F,
]

const overlaps = (one: Area, other: Area) =>
  one.x < other.x + other.width && other.x < one.x + one.width && one.y < other.y + other.height && other.y < one.y + one.height

/** Turns an area along with its page. */
export function turnArea(area: Area, turns: number): Area {
  let { x, y, width, height } = area
  for (let left = quarterTurns(turns); left > 0; left--) [x, y, width, height] = [1 - y - height, x, height, width]
  return { x, y, width, height }
}

const isSame = (one: Uint8Array, other: Uint8Array) =>
  one.length === other.length && one.every((byte, index) => byte === other[index])

function numbersIn(lib: Library, dict: PDFDict, key: string, fallback: number[]): number[] {
  const list = dict.lookup(lib.PDFName.of(key))
  if (!(list instanceof lib.PDFArray)) return fallback
  const numbers = list.asArray().flatMap((item) => {
    const found = dict.context.lookup(item)
    return found instanceof lib.PDFNumber ? [found.asNumber()] : []
  })
  return numbers.length === fallback.length ? numbers : fallback
}

function placementsOn(lib: Library, page: PDFPage): Placement[] {
  const { node, doc } = page
  const { context } = doc
  const found: Placement[] = []
  const key = (name: string) => lib.PDFName.of(name)
  const dictIn = (dict: PDFDict | undefined, name: string) => {
    const inner = dict?.lookup(key(name))
    return inner instanceof lib.PDFDict ? inner : undefined
  }
  const box = shownBox(page)
  const turns = page.getRotation().angle / 90

  /** Where a rectangle is on the page as it is shown. */
  const areaOf = ([left, bottom, right, top]: number[], [a, b, c, d, e, f]: Matrix): Area => {
    const corners = [[left!, bottom!], [right!, bottom!], [left!, top!], [right!, top!]] as const
    const across = corners.map(([x, y]) => (a * x + c * y + e - box.x) / box.width)
    const down = corners.map(([x, y]) => 1 - (b * x + d * y + f - box.y) / box.height)
    const [x, y] = [Math.min(...across), Math.min(...down)]
    return turnArea({ x, y, width: Math.max(...across) - x, height: Math.max(...down) - y }, turns)
  }
  const read = (stream: PDFObject | undefined) => {
    if (!(stream instanceof lib.PDFRawStream)) return null
    try {
      return new TextDecoder('latin1').decode(lib.decodePDFRawStream(stream).decode())
    } catch {
      return null
    }
  }
  const add = (stream: PDFObject | undefined, area?: Area) => {
    if (stream instanceof lib.PDFRawStream && stream.contents.length) found.push({ bytes: stream.contents, area })
  }
  const isPainted = (content: string) => tokensOf(content).some(({ operator }) => operator && PAINTS.has(operator))

  /** Everything that can be drawn from here, for parts of which the place isn't known. */
  const addAll = (parts: (PDFObject | undefined)[], area?: Area) => {
    for (const ref of reachable(lib, context, parts)) {
      const object = context.lookup(ref)
      if (!(object instanceof lib.PDFStream)) continue
      const kind = object.dict.lookup(key('Subtype'))
      if (kind === key('Image')) add(object, area)
      else if (kind === key('Form') || object.dict.has(key('PatternType'))) {
        const content = read(object)
        if (content === null || isPainted(content)) add(object, area)
      }
    }
  }

  const visit = (content: string, resources: PDFDict | undefined, start: Matrix, depth: number) => {
    let matrix = start
    const saved: Matrix[] = []
    const { names } = usedNames(content)
    let operands: number[] = []
    let last = ''
    for (const { name, operator, inline } of tokensOf(content)) {
      if (name !== undefined) last = name
      else if (inline !== undefined) {
        found.push({ bytes: Uint8Array.from(inline, (letter) => letter.charCodeAt(0)), area: areaOf([0, 0, 1, 1], matrix) })
      } else if (operator !== undefined) {
        const number = Number(operator)
        if (!Number.isNaN(number)) {
          operands.push(number)
          continue
        }
        if (operator === 'q') saved.push(matrix)
        else if (operator === 'Q') matrix = saved.pop() ?? matrix
        else if (operator === 'cm' && operands.length >= 6) matrix = multiply(operands.slice(-6) as Matrix, matrix)
        else if (operator === 'Do') draw(resources, last, matrix, depth)
        operands = []
      }
    }
    for (const kind of ['Pattern', 'ExtGState', 'Font']) {
      const items = dictIn(resources, kind)
      for (const [item, value] of items?.entries() ?? []) if (names.has(item.decodeText())) addAll([value])
    }
  }
  const draw = (resources: PDFDict | undefined, name: string, matrix: Matrix, depth: number) => {
    const entry = dictIn(resources, 'XObject')?.entries().find(([item]) => item.decodeText() === name)
    const object = context.lookup(entry?.[1])
    if (!(object instanceof lib.PDFStream)) return
    if (object.dict.lookup(key('Subtype')) !== key('Form')) return add(object, areaOf([0, 0, 1, 1], matrix))
    const own = multiply(numbersIn(lib, object.dict, 'Matrix', WHOLE) as Matrix, matrix)
    const area = areaOf(numbersIn(lib, object.dict, 'BBox', [0, 0, 0, 0]), own)
    const content = read(object)
    if (content === null || depth > MAX_DEPTH) return addAll([entry![1]], area)
    if (isPainted(content)) add(object, area)
    visit(content, dictIn(object.dict, 'Resources') ?? resources, own, depth + 1)
  }

  const streams = itemsOf(lib, node, 'Contents').map((part) => context.lookup(part))
  const contents = streams.map(read)
  const resources = node.Resources()
  if (contents.includes(null)) addAll([resources])
  // Lines can also be drawn without being a picture, so then the whole drawing is compared.
  for (const [index, content] of contents.entries()) if (content === null || isPainted(content)) add(streams[index])
  visit(contents.map((content) => content ?? '').join('\n'), resources, WHOLE, 0)

  for (const item of itemsOf(lib, node, 'Annots')) {
    const note = context.lookup(item)
    if (note instanceof lib.PDFDict) addAll([note.get(key('AP'))], areaOf(numbersIn(lib, note, 'Rect', [0, 0, 0, 0]), WHOLE))
  }
  return found
}

/**
 * Pages where a picture or drawing that is under a box can still be seen, also on a page that was
 * replaced. When it isn't certain that something is under a box, it counts too.
 */
export async function pagesWithSamePicture(before: Blob, after: Blob, areas: Map<number, Area[]>): Promise<number[]> {
  const lib = await loadLibrary()
  const placementsIn = (doc: PDFDocument) => doc.getPages().map((page) => placementsOn(lib, page))
  const original = placementsIn(await openPdf(lib, before))
  const result = placementsIn(await openPdf(lib, after))
  const isCovered = ({ area }: Placement, boxes: Area[]) => !area || boxes.some((box) => overlaps(area, box))
  const isOnPage = ({ area }: Placement) => !area || overlaps(area, { x: 0, y: 0, width: 1, height: 1 })
  const removed = [...areas].flatMap(([index, boxes]) =>
    original[index]!.filter((item) => isCovered(item, boxes)).map((item) => ({ ...item, index })),
  )
  return result.flatMap((items, index) => {
    const boxes = areas.get(index)
    // What is outside the page is not in the picture that replaced it.
    const left = boxes ? original[index]!.filter((item) => isOnPage(item) && !(item.area && isCovered(item, boxes))) : items
    const isLeft = left.some(({ bytes, area }) =>
      removed.some((item) => (area || item.index !== index) && isSame(item.bytes, bytes)),
    )
    return isLeft ? [index] : []
  })
}
