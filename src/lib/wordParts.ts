import { attribute, child, find, isOn } from './wordNumbers'

/** These only wrap text, but the converter leaves out everything inside them. */
const WRAPPERS = ['fldSimple', 'dir', 'bdo']
/** What a hidden run has to keep, or the rest of a field would be read wrongly. */
const KEPT_IN_HIDDEN = new Set(['rPr', 'fldChar', 'instrText'])
const UNSUPPORTED = ['OLEObject', 'symEx', 'altChunk']
const DRAWN_ELSEWHERE = /\/(chart|chartex|diagram)$/

/** Finds elements that belong to another part of the file format, such as formulas. */
const findAny = (body: Document, name: string) => Array.from(body.getElementsByTagNameNS('*', name))

/** Makes an element of Word itself. */
function make(body: Document, name: string, ...content: (Element | string)[]): Element {
  const element = body.createElementNS(body.documentElement.namespaceURI, `w:${name}`)
  element.append(...content)
  return element
}

function makeText(body: Document, text: string): Element {
  const element = make(body, 't', text)
  element.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
  return element
}

const textIn = (part: Element | undefined) =>
  Array.from(part?.getElementsByTagNameNS('*', 't') ?? [], ({ textContent }) => textContent).join('')

/** A run of text, on the line or as superscript or subscript. */
function makeRun(body: Document, text: string, position?: 'superscript' | 'subscript'): Element {
  if (!position) return make(body, 'r', makeText(body, text))
  const align = make(body, 'vertAlign')
  align.setAttributeNS(body.documentElement.namespaceURI, 'w:val', position)
  return make(body, 'r', make(body, 'rPr', align), makeText(body, text))
}

/** A formula as text, or null when it needs more than one line. "a over b" is not "ab". */
function formulaRuns(body: Document, formula: Element): Element[] | null {
  const runs: Element[] = []
  for (const part of formula.children) {
    const small = { sSup: 'sup', sSub: 'sub' }[part.localName]
    if (part.localName === 'r') runs.push(makeRun(body, textIn(part)))
    else if (small) {
      const parts = [child(part, 'e'), child(part, small)]
      const isPlain = parts.every((inner) => Array.from(inner?.children ?? []).every(({ localName }) => ['r', 'ctrlPr'].includes(localName)))
      if (!isPlain) return null
      runs.push(makeRun(body, textIn(parts[0])), makeRun(body, textIn(parts[1]), small === 'sup' ? 'superscript' : 'subscript'))
    } else return null
  }
  return runs
}

/** Returns false when a formula only gets a mark. */
function showFormulas(body: Document, mark: string): boolean {
  let isComplete = true
  for (const paragraph of findAny(body, 'oMathPara')) {
    paragraph.replaceWith(...Array.from(paragraph.children).filter(({ localName }) => localName === 'oMath'))
  }
  for (const formula of findAny(body, 'oMath')) {
    const runs = formulaRuns(body, formula)
    if (!runs) isComplete = false
    formula.replaceWith(...(runs ?? [makeRun(body, mark)]))
  }
  return isComplete
}

/** Whether a style, or a style that it is based on, hides its text. */
function hiddenBy(styles: Map<string, Element>, id: string | undefined): boolean {
  const seen = new Set<string>()
  while (id && !seen.has(id)) {
    seen.add(id)
    const style = styles.get(id)
    const vanish = child(style, 'rPr', 'vanish')
    if (vanish) return isOn(vanish)
    id = attribute(child(style, 'basedOn'))
  }
  return false
}

function removeHidden(body: Document, styles: Map<string, Element>) {
  const isHidden = (properties: Element | undefined, style: string | undefined) => {
    const vanish = child(properties, 'vanish')
    return vanish ? isOn(vanish) : hiddenBy(styles, attribute(child(properties, 'rStyle'))) || hiddenBy(styles, style)
  }
  for (const paragraph of find(body, 'p')) {
    const properties = child(paragraph, 'pPr')
    const style = attribute(child(properties, 'pStyle'))
    const runs = find(paragraph, 'r').filter((run) => nearest(run, 'p') === paragraph)
    const hidden = runs.filter((run) => isHidden(child(run, 'rPr'), style))
    for (const part of hidden.flatMap((run) => Array.from(run.children))) {
      if (!KEPT_IN_HIDDEN.has(part.localName)) part.remove()
    }
    // Without its end, a paragraph that is hidden completely has no number either.
    const isGone = hidden.length === runs.length && isHidden(child(properties, 'rPr'), style)
    if (isGone && !child(properties, 'sectPr')) paragraph.remove()
  }
}

function nearest(element: Element, name: string): Element | null {
  let parent = element.parentElement
  while (parent && parent.localName !== name) parent = parent.parentElement
  return parent
}

/** The chosen value of an older drop-down is only in its settings. */
function showDropDowns(body: Document) {
  for (const list of find(body, 'ddList')) {
    const chosen = Number(attribute(child(list, 'result')) ?? attribute(child(list, 'default')) ?? 0)
    const value = attribute(Array.from(list.children).filter(({ localName }) => localName === 'listEntry')[chosen])
    if (value) nearest(list, 'fldChar')?.after(makeText(body, value))
  }
}

/**
 * Changes what the converter would leave out, or would show although it is hidden.
 * Returns false when something is missing from the preview.
 */
export function showAllText(body: Document, styles: Map<string, Element>, formulaMark: string): boolean {
  removeHidden(body, styles)
  for (const wrapper of WRAPPERS.flatMap((name) => find(body, name))) wrapper.replaceWith(...wrapper.children)
  // The text itself, without the small text above it that tells how to read it.
  for (const ruby of find(body, 'ruby')) ruby.replaceWith(...(child(ruby, 'rubyBase')?.children ?? []))
  showDropDowns(body)
  const hasAllFormulas = showFormulas(body, formulaMark)
  const isUnsupported =
    UNSUPPORTED.some((name) => findAny(body, name).length) ||
    findAny(body, 'graphicData').some((data) => DRAWN_ELSEWHERE.test(data.getAttribute('uri') ?? ''))
  return hasAllFormulas && !isUnsupported
}
