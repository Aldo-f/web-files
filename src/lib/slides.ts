import { t } from '@/i18n'
import type { MemoryFolder } from './folders'
import { linksOf, pathOfMain, readXml } from './office'
import { childOf, countOf, PreviewHtml, valueOf } from './previewHtml'

/** The same on every slide, or only a number. */
const SKIPPED = new Set(['dt', 'ftr', 'hdr', 'sldNum'])
const LIST_PLACES = new Set(['body', 'obj', 'subTitle'])

/** Resolves a path such as ppt/slides/../media/a.png. */
export function resolvePath(path: string): string {
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return parts.join('/')
}

/** The heading above a slide. */
export const slideTitle = (html: PreviewHtml, number: number, title: string, isHidden: boolean) => {
  const text = t.value.slide(number) + (title ? `: ${title}` : '')
  return html.element('h2', html.text(isHidden ? t.value.hiddenSheet(text) : text))
}

/** Gives the text and pictures of each slide of a PowerPoint file, in the order for screen readers. */
export async function presentationHtml(root: MemoryFolder, html: PreviewHtml): Promise<string> {
  const path = (await pathOfMain(root)) ?? 'ppt/presentation.xml'
  const presentation = await readXml(root, path)
  const links = await linksOf(root, path)
  const slides = Array.from(childOf(presentation.documentElement, 'sldIdLst')?.children ?? [])
  const parts: string[] = []
  for (const [index, item] of slides.entries()) {
    // The number of the slide is in `id`, and the link to it in `r:id`.
    const id = Array.from(item.attributes).find(({ localName, prefix }) => prefix && localName === 'id')?.value
    const slide = links.find((link) => link.id === id)?.path
    parts.push(await new Slide(root, html, resolvePath(slide ?? ''), index + 1).read())
  }
  return parts.join('')
}

class Slide {
  private title = ''
  private pictures = new Map<string, string>()

  constructor(
    private readonly root: MemoryFolder,
    private readonly html: PreviewHtml,
    private readonly path: string,
    private readonly number: number,
  ) {}

  async read(): Promise<string> {
    const { documentElement: slide } = await readXml(this.root, this.path)
    this.pictures = new Map((await linksOf(this.root, this.path)).map((link) => [link.id, resolvePath(link.path)]))
    const contents = await this.shapes(childOf(slide, 'cSld', 'spTree'))
    return slideTitle(this.html, this.number, this.title, valueOf(slide, 'show') === '0') + contents
  }

  private async shapes(tree: Element | undefined): Promise<string> {
    const parts: string[] = []
    for (const shape of tree?.children ?? []) parts.push(await this.shape(shape))
    return parts.join('')
  }

  private async shape(shape: Element): Promise<string> {
    if (shape.localName === 'grpSp') return this.shapes(shape)
    if (shape.localName === 'sp') return this.box(shape)
    if (shape.localName === 'pic') return this.picture(shape)
    if (shape.localName === 'graphicFrame') return this.frame(shape)
    if (shape.localName !== 'AlternateContent') return ''
    // Something new, with a picture or older shape for programs that don't know it.
    this.html.isIncomplete = true
    const older = childOf(shape, 'Fallback')
    return this.shapes(older?.children.length ? older : childOf(shape, 'Choice'))
  }

  private box(shape: Element): string {
    const place = childOf(shape, 'nvSpPr', 'nvPr', 'ph')
    const kind = place && (valueOf(place, 'type') ?? 'obj')
    if (kind && SKIPPED.has(kind)) return ''
    const body = childOf(shape, 'txBody')
    if ((kind === 'title' || kind === 'ctrTitle') && !this.title) {
      this.title = (body?.textContent ?? '').replace(/\s+/g, ' ').trim()
      return ''
    }
    return this.paragraphs(body, !!kind && LIST_PLACES.has(kind))
  }

  /** In the place for text of a slide, paragraphs are a list unless they say otherwise. */
  private paragraphs(body: Element | undefined, isList: boolean): string {
    const lines = Array.from(body?.children ?? [])
      .filter(({ localName }) => localName === 'p')
      .map((paragraph) => {
        const properties = childOf(paragraph, 'pPr')
        const hasSign = !!childOf(properties, 'buChar') || !!childOf(properties, 'buBlip')
        const isPlain = !!childOf(properties, 'buNone')
        const isNumbered = !!childOf(properties, 'buAutoNum')
        return {
          text: this.runs(paragraph),
          level: Math.min(Number(valueOf(properties, 'lvl') ?? 0) || 0, 8),
          kind: isNumbered ? 'ol' : hasSign || (isList && !isPlain) ? 'ul' : 'p',
          start: Number(valueOf(childOf(properties, 'buAutoNum'), 'startAt') ?? 1) || 1,
        }
      })
      .filter(({ text }) => text.trim())
    // One line is no list.
    if (lines.length === 1 && lines[0]!.kind === 'ul') lines[0]!.kind = 'p'
    const counters: number[] = []
    return lines
      .map(({ text, level, kind, start }) => {
        counters.length = Math.min(counters.length, level + 1)
        if (kind === 'p') return this.html.element('p', text)
        if (kind === 'ol') counters[level] = counters[level] === undefined ? start : counters[level] + 1
        const item = this.html.element('li', kind === 'ol' ? `${counters[level]}. ${text}` : text)
        return Array(level + 1).fill(kind).reduce<string>((inner, name) => this.html.element(name, inner), item)
      })
      .join('')
      // Items next to each other are one list.
      .replace(/(?:<\/(?:ul|ol)>)+(?:<(?:ul|ol)>)+/g, joinLists)
  }

  private runs(paragraph: Element): string {
    return Array.from(paragraph.children, (part) => {
      if (part.localName === 'br') return '<br>'
      if (part.localName !== 'r' && part.localName !== 'fld') return ''
      const properties = childOf(part, 'rPr')
      const isOn = (name: string) => /^(1|true)$/.test(valueOf(properties, name) ?? '')
      let text = this.html.text(childOf(part, 't')?.textContent ?? '')
      if (isOn('i')) text = this.html.element('em', text)
      return isOn('b') ? this.html.element('strong', text) : text
    }).join('')
  }

  private async picture(shape: Element): Promise<string> {
    const id = valueOf(childOf(shape, 'blipFill', 'blip'), 'embed')
    const description = valueOf(childOf(shape, 'nvPicPr', 'cNvPr'), 'descr')
    const picture = await this.html.picture(this.pictures.get(id ?? '') ?? '', description)
    if (!picture) this.html.isIncomplete = true
    return picture ? this.html.element('p', picture) : ''
  }

  private async frame(shape: Element): Promise<string> {
    const table = childOf(shape, 'graphic', 'graphicData', 'tbl')
    if (!table) {
      // Such as a chart, which is drawn by the program itself.
      this.html.isIncomplete = true
      return ''
    }
    const rows = Array.from(table.children).filter(({ localName }) => localName === 'tr')
    const isCovered = (cell: Element) => valueOf(cell, 'hMerge') === '1' || valueOf(cell, 'vMerge') === '1'
    const cells = (row: Element) =>
      Array.from(row.children).filter((cell) => cell.localName === 'tc' && !isCovered(cell))
    const contents = rows.map((row) =>
      this.html.element('tr', cells(row).map((cell) =>
        this.html.element('td', this.paragraphs(childOf(cell, 'txBody'), false), {
          colspan: valueOf(cell, 'gridSpan') && countOf(cell, 'gridSpan', 1000),
          rowspan: valueOf(cell, 'rowSpan') && countOf(cell, 'rowSpan', 1000),
        })).join('')))
    return this.html.element('table', contents.join(''))
  }
}

/** Leaves out the lists that end and start again at the same depth. */
export function joinLists(tags: string): string {
  const closing = Array.from(tags.matchAll(/<\/(ul|ol)>/g), ([, name]) => name)
  const opening = Array.from(tags.matchAll(/<(ul|ol)>/g), ([, name]) => name)
  while (closing.length && opening.length && closing.at(-1) === opening[0]) {
    closing.pop()
    opening.shift()
  }
  return closing.map((name) => `</${name}>`).join('') + opening.map((name) => `<${name}>`).join('')
}
