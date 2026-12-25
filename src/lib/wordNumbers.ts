interface Level {
  start: number
  format: string
  /** Such as "%1.%2)", where %2 is the number of the second level. */
  text: string
  /** What stands between the number and the text. */
  gap: string
  /** The level after which this one starts again, or 0 for never. */
  restart: number
  /** Shows the numbers of the other levels as 1, 2, 3 too. */
  plain: boolean
}

interface List {
  /** Lists with the same key count on together. */
  key: string
  levels: Map<number, Level>
  /** Where this list starts again, for each level. */
  starts: Map<number, number>
}

interface Place {
  list?: string
  level?: number
}

const LAST_LETTER = 26
const ROMAN: [number, string][] = [
  [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'],
  [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i'],
]

/** Word goes on after z with aa, bb and cc. */
const letters = (value: number) =>
  value < 1
    ? ''
    : String.fromCharCode(97 + ((value - 1) % LAST_LETTER)).repeat(Math.ceil(value / LAST_LETTER))

function roman(value: number): string {
  let result = ''
  for (const [amount, sign] of ROMAN) {
    for (; value >= amount; value -= amount) result += sign
  }
  return result
}

export const NUMBER_FORMATS: Record<string, (value: number) => string> = {
  decimal: String,
  decimalZero: (value) => String(value).padStart(2, '0'),
  lowerLetter: letters,
  upperLetter: (value) => letters(value).toUpperCase(),
  lowerRoman: roman,
  upperRoman: (value) => roman(value).toUpperCase(),
  none: () => '',
  bullet: () => '',
}

/** Finds elements of Word, whatever prefix the file uses for them. */
export const find = (parent: Element | Document, name: string): Element[] => {
  const root = parent instanceof Element ? parent : parent.documentElement
  return Array.from(root.getElementsByTagNameNS(root.namespaceURI, name))
}

export const child = (parent: Element | undefined, ...path: string[]): Element | undefined =>
  path.reduce<Element | undefined>(
    (element, name) => Array.from(element?.children ?? []).find(({ localName }) => localName === name),
    parent,
  )

export const attribute = (element: Element | undefined, name = 'val') =>
  element?.getAttributeNS(element.namespaceURI, name) ?? undefined

const numberOf = (element: Element | undefined, name?: string) => {
  const value = attribute(element, name)
  return value === undefined || !Number.isFinite(Number(value)) ? undefined : Number(value)
}

/** Settings such as w:vanish are on, unless their value says otherwise. */
export const isOn = (element: Element | undefined) =>
  !!element && !['0', 'false', 'off'].includes(attribute(element) ?? '')

const GAPS: Record<string, string> = { nothing: '' }

function readLevel(element: Element): Level {
  return {
    start: numberOf(child(element, 'start')) ?? 0,
    format: attribute(child(element, 'numFmt')) ?? 'decimal',
    text: attribute(child(element, 'lvlText')) ?? '',
    gap: GAPS[attribute(child(element, 'suff')) ?? ''] ?? ' ',
    restart: numberOf(child(element, 'lvlRestart')) ?? Infinity,
    plain: isOn(child(element, 'isLgl')),
  }
}

const readPlace = (properties: Element | undefined): Place => ({
  list: attribute(child(properties, 'numPr', 'numId')),
  level: numberOf(child(properties, 'numPr', 'ilvl')),
})

/** The lists of a document, and the numbers they have reached. */
class Lists {
  /** False when a number had to be left out. */
  isComplete = true
  private readonly lists = new Map<string, List>()
  private readonly levelOfStyle = new Map<string, number>()
  private readonly counts = new Map<string, (number | undefined)[]>()
  private readonly used = new Set<string>()

  constructor(
    numbering: Document,
    private readonly styles: Map<string, Element>,
  ) {
    const kinds = new Map(find(numbering, 'abstractNum').map((kind) => [attribute(kind, 'abstractNumId'), kind]))
    const kindOfNumber = new Map(
      find(numbering, 'num').map((list) => [attribute(list, 'numId'), attribute(child(list, 'abstractNumId'))]),
    )
    for (const element of find(numbering, 'num')) {
      let kind = kinds.get(attribute(child(element, 'abstractNumId')))
      const link = attribute(child(kind, 'numStyleLink'))
      if (link) kind = kinds.get(kindOfNumber.get(readPlace(child(styles.get(link), 'pPr')).list))
      if (kind) this.lists.set(attribute(element, 'numId') ?? '', this.readList(element, kind))
    }
  }

  private readList(element: Element, kind: Element): List {
    const levels = new Map<number, Level>()
    const starts = new Map<number, number>()
    for (const level of find(kind, 'lvl')) {
      const index = numberOf(level, 'ilvl') ?? 0
      levels.set(index, readLevel(level))
      const style = attribute(child(level, 'pStyle'))
      if (style) this.levelOfStyle.set(style, index)
    }
    for (const change of find(element, 'lvlOverride')) {
      const index = numberOf(change, 'ilvl') ?? 0
      const level = child(change, 'lvl')
      if (level) levels.set(index, readLevel(level))
      const start = numberOf(child(change, 'startOverride'))
      if (start !== undefined) starts.set(index, start)
    }
    return { key: attribute(kind, 'abstractNumId') ?? '', levels, starts }
  }

  /** A paragraph can also be in a list because of its style, or a style that one is based on. */
  private placeOf(properties: Element | undefined): Place {
    const place = readPlace(properties)
    const seen = new Set<string>()
    let style = attribute(child(properties, 'pStyle'))
    while (style && !seen.has(style) && place.list === undefined) {
      seen.add(style)
      const found = readPlace(child(this.styles.get(style), 'pPr'))
      place.list = found.list
      if (found.list !== undefined) place.level ??= this.levelOfStyle.get(style) ?? found.level
      style = attribute(child(this.styles.get(style), 'basedOn'))
    }
    return place
  }

  /** Counts a paragraph, and returns what Word shows before it. */
  next(properties: Element | undefined): string {
    const { list: id = '0', level: index = 0 } = this.placeOf(properties)
    const list = this.lists.get(id)
    const level = list?.levels.get(index)
    if (!list || !level) return ''
    const counts = this.count(id, list, index)
    // The preview draws bullets itself.
    if (level.format === 'bullet') return ''
    let isKnown = true
    const text = level.text.replace(/%([1-9])/g, (_, digit) => {
      const shown = list.levels.get(Number(digit) - 1)
      const format = level.plain ? String : NUMBER_FORMATS[shown?.format ?? '']
      if (!shown || !format) isKnown = false
      return shown && format ? format(counts[Number(digit) - 1] ?? shown.start) : ''
    })
    // No number is better than a wrong one.
    if (!isKnown) this.isComplete = false
    return isKnown && text ? text + level.gap : ''
  }

  private count(id: string, list: List, index: number): (number | undefined)[] {
    const counts = this.counts.get(list.key) ?? []
    this.counts.set(list.key, counts)
    if (!this.used.has(id)) {
      this.used.add(id)
      for (const level of list.starts.keys()) counts[level] = undefined
    }
    const start = list.starts.get(index) ?? list.levels.get(index)!.start
    const last = counts[index]
    counts[index] = last === undefined ? start : last + 1
    for (const [deeper, { restart }] of list.levels) {
      if (deeper > index && index < restart) counts[deeper] = undefined
    }
    return counts
  }
}

/** Moved and deleted paragraphs are not in the preview, and a drawing is in the file twice. */
function isLeftOut(paragraph: Element, properties: Element | undefined): boolean {
  if (child(properties, 'rPr', 'del') || child(properties, 'rPr', 'moveFrom')) return true
  for (let parent = paragraph.parentElement; parent; parent = parent.parentElement) {
    if (parent.localName === 'Choice') return true
  }
  return false
}

/**
 * Puts the number of each list item in its text, because the preview can only count 1, 2, 3.
 * Returns false when it can't show the format of some numbers.
 */
export function addListNumbers(body: Document, numbering: Document, styles: Map<string, Element>): boolean {
  const lists = new Lists(numbering, styles)
  for (const paragraph of find(body, 'p')) {
    const properties = child(paragraph, 'pPr')
    const number = isLeftOut(paragraph, properties) ? '' : lists.next(properties)
    if (!number) continue
    const [run, text] = ['w:r', 'w:t'].map((name) => body.createElementNS(paragraph.namespaceURI, name))
    text!.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
    text!.textContent = number
    run!.append(text!)
    if (properties) properties.after(run!)
    else paragraph.prepend(run!)
  }
  return lists.isComplete
}
