import type { PDFDict, PDFDocument, PDFObject } from 'pdf-lib'
import { PdfError, type Library } from './pdf'
import { replaceItems } from './pdfCleanup'

/** The names in drawing instructions. */
interface Used {
  names: Set<string>
  /** Pictures and groups that are really drawn. */
  drawn: Set<string>
}

const plainName = (name: string) =>
  name.replace(/#([0-9a-f]{2})/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)))

/** Passes over texts, because those can hold anything. */
function skipText(content: string, start: number) {
  let depth = 0
  for (let index = start; index < content.length; index++) {
    const character = content[index]
    if (character === '\\') index++
    else if (character === '(') depth++
    else if (character === ')' && --depth === 0) return index + 1
  }
  return content.length
}

/** One of these: a name, an operator or number, or the bytes of a picture between the instructions. */
interface Token {
  name?: string
  operator?: string
  inline?: string
}

/** The parts of drawing instructions, without texts and comments. */
export function tokensOf(content: string): Token[] {
  const found: Token[] = []
  const token = /%[^\r\n]*|\/([^\s()<>[\]{}/%]*)|<[0-9a-fA-F\s]*>|\(|([^\s()<>[\]{}/%]+)/g
  for (let match = token.exec(content); match; match = token.exec(content)) {
    const [text, name, operator] = match
    if (text === '(') token.lastIndex = skipText(content, match.index)
    else if (name !== undefined) found.push({ name: plainName(name) })
    else if (operator === 'ID') {
      // The picture that follows can have any bytes.
      const start = token.lastIndex
      const end = /\sEI(?=\s|$)/g
      end.lastIndex = start
      token.lastIndex = end.exec(content) ? end.lastIndex : content.length
      found.push({ inline: content.slice(start, token.lastIndex) })
    } else if (operator !== undefined) found.push({ operator })
  }
  return found
}

export function usedNames(content: string): Used {
  const used: Used = { names: new Set(), drawn: new Set() }
  let last = ''
  for (const { name, operator } of tokensOf(content)) {
    if (name !== undefined) used.names.add((last = name))
    else if (operator === 'Do') used.drawn.add(last)
  }
  return used
}

function join(used: Used, more: Used) {
  for (const name of more.names) used.names.add(name)
  for (const name of more.drawn) used.drawn.add(name)
}

/**
 * Pages often share one list of pictures and fonts, also when they don't use all of it. This leaves
 * only what each page draws. Fails when the drawing instructions can't be read.
 */
export function pruneResources(lib: Library, doc: PDFDocument) {
  const { context } = doc
  const key = (name: string) => lib.PDFName.of(name)
  const seen = new Map<PDFDict, Used>()

  const read = (stream: PDFObject | undefined) => {
    if (!stream) return ''
    if (!(stream instanceof lib.PDFRawStream)) throw new PdfError('unsure')
    try {
      return new TextDecoder('latin1').decode(lib.decodePDFRawStream(stream).decode())
    } catch {
      throw new PdfError('unsure')
    }
  }
  const dictIn = (dict: PDFDict, name: string) => {
    const found = dict.lookup(key(name))
    return found instanceof lib.PDFDict ? found : undefined
  }
  const nested = (object: PDFObject | undefined): Used => {
    if (object instanceof lib.PDFStream) {
      const { dict } = object
      const isDrawing = dict.lookup(key('Subtype')) === key('Form') || dict.has(key('PatternType'))
      return isDrawing ? prune(dict, () => read(object)) : usedNames('')
    }
    if (!(object instanceof lib.PDFDict)) return usedNames('')
    // A font that is made of drawings.
    const letters = dictIn(object, 'CharProcs')
    if (letters) return prune(object, () => letters.values().map((letter) => read(context.lookup(letter))).join('\n'))
    const mask = dictIn(object, 'SMask')
    return mask ? nested(mask.lookup(key('G'))) : usedNames('')
  }

  /** Returns the names that have to come from the list of what this is a part of. */
  const prune = (owner: PDFDict, content: () => string): Used => {
    const known = seen.get(owner)
    if (known) return known
    const inherited = usedNames('')
    seen.set(owner, inherited)
    const used = usedNames(content())
    const list = dictIn(owner, 'Resources')
    if (!list) {
      join(inherited, used)
      return inherited
    }
    const isUsed = (kind: string, name: string) => (kind === 'XObject' ? used.drawn : used.names).has(name)
    const visited = new Set<string>()
    // What is drawn can use names from this list too, so go on until nothing is added.
    for (let count = -1; count !== visited.size; ) {
      count = visited.size
      for (const kind of ['XObject', 'Pattern', 'Font', 'ExtGState']) {
        for (const [name, value] of dictIn(list, kind)?.entries() ?? []) {
          const plain = plainName(name.asString().slice(1))
          if (visited.has(`${kind}/${plain}`) || !isUsed(kind, plain)) continue
          visited.add(`${kind}/${plain}`)
          join(used, nested(context.lookup(value)))
        }
      }
    }
    // A copy, because another page can need other parts.
    const left = list.clone()
    for (const [kind, value] of list.entries()) {
      const items = context.lookup(value)
      if (!(items instanceof lib.PDFDict)) continue
      const kept = items.clone()
      for (const name of kept.keys()) {
        if (!isUsed(kind.asString().slice(1), plainName(name.asString().slice(1)))) kept.delete(name)
      }
      left.set(kind, kept)
    }
    owner.set(key('Resources'), left)
    return inherited
  }

  const visitLooks = (look: PDFObject | undefined) => {
    if (look instanceof lib.PDFStream) prune(look.dict, () => read(look))
    else if (look instanceof lib.PDFDict) for (const value of look.values()) visitLooks(context.lookup(value))
  }

  for (const { node } of doc.getPages()) {
    const content = node.lookup(lib.PDFName.Contents)
    const streams = content instanceof lib.PDFArray ? content.asArray().map((part) => context.lookup(part)) : [content]
    prune(node, () => streams.map(read).join('\n'))
    const notes = node.lookup(lib.PDFName.Annots)
    if (!(notes instanceof lib.PDFArray)) continue
    // Something that is not a note can't be checked.
    replaceItems(notes, notes.asArray().filter((note) => context.lookup(note) instanceof lib.PDFDict))
    for (const note of notes.asArray()) visitLooks(dictIn(context.lookup(note) as PDFDict, 'AP'))
  }
}
