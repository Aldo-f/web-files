import { File as NodeFile } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { CsvReader, readTable, readWholeTable } from '../csv'
import { readText, TEXT_LIMIT } from '../preview'

const rows = (text: string, name = 'a.csv') => readTable(text, name).sheet.rows
const file = (...parts: (string | Uint8Array<ArrayBuffer>)[]) => new NodeFile(parts, 'a.csv') as unknown as File

describe('reading a table from text', () => {
  it.each([
    ['semicolons', 'name;price\n00123;12,50', [['name', 'price'], ['00123', '12,50']]],
    ['semicolons with decimal commas in every row', '1,5;2,5\n3,5;4,5', [['1,5', '2,5'], ['3,5', '4,5']]],
    ['commas', 'a,b\r\nc,d\r\n', [['a', 'b'], ['c', 'd']]],
    ['tabs', 'a\tb,c\nd\te;f', [['a', 'b,c'], ['d', 'e;f']]],
    ['commas with some semicolons', 'a,b\nx;y,c\nd,e', [['a', 'b'], ['x;y', 'c'], ['d', 'e']]],
    ['separators and line breaks in quotes', '"Jansen; Piet";12,50\r\n"two\r\nlines";1', [['Jansen; Piet', '12,50'], ['two\nlines', '1']]],
    ['quotes in a value', 'size;note\n5" pipe;"say ""hi"""\n"";x', [['size', 'note'], ['5" pipe', 'say "hi"'], ['', 'x']]],
    ['a line that names the separator', 'sep=|\r\na|b;c', [['a', 'b;c']]],
    ['rows of another length and empty lines', 'a;b;c\n\nd', [['a', 'b', 'c'], ['', '', ''], ['d', '', '']]],
    ['one column', 'a\nb', [['a'], ['b']]],
    ['nothing', '', []],
  ])('finds %s', (_, text, expected) => expect(rows(text)).toEqual(expected))

  it('takes the tab for .tsv, also when there are more commas', () => {
    expect(rows('a, b\nc, d', 'a.tsv')).toEqual([['a, b'], ['c, d']])
  })

  it('gives the same rows for pieces of any size', () => {
    const text = 'a;"b ""x""\r\n;y";c\r\n;5";\r"";d;e\n'
    for (let size = 1; size <= text.length; size++) {
      const reader = new CsvReader(';')
      for (let from = 0; from < text.length; from += size) reader.push(text.slice(from, from + size))
      reader.end()
      expect(reader.rows, `pieces of ${size}`).toEqual([['a', 'b "x"\n;y', 'c'], ['', '5"', ''], ['', 'd', 'e']])
    }
  })

  it('shows 500 rows and 50 columns, and counts all rows', () => {
    const wide = Array.from({ length: 60 }, (_, index) => index).join(';')
    const { sheet, total } = readTable(`${wide}\n`.repeat(600), 'a.csv')
    expect([sheet.rows.length, sheet.rows[0]!.length, sheet.cut, total]).toEqual([500, 50, true, 600])
    expect(readTable('a;b', 'a.csv').sheet.cut).toBe(false)
  })

  it('does not show a whole file in one cell when a quote never closes', () => {
    const { sheet } = readTable(`a;b\n"${'x;y\n'.repeat(100_000)}`, 'a.csv')
    expect(sheet.rows[1]![0]!.length).toBeLessThan(40_000)
    expect(sheet.cut).toBe(true)
  })
})

describe('reading a large file', () => {
  const whole = async (contents: File) => {
    const { text, encoding } = await readText(contents)
    return readWholeTable(contents, text, encoding, new AbortController().signal)
  }

  it('counts the rows after the part that is shown as text', async () => {
    const line = 'é;12,50\r\n'
    const count = Math.ceil((2.5 * 1024 * 1024) / line.length)
    const { sheet, total } = await whole(file('sep=;\n', line.repeat(count)))
    expect(total).toBe(count)
    expect(sheet.rows[499]).toEqual(['é', '12,50'])
  })

  it.each([
    ['UTF-16 of Excel', (text: string) => Buffer.from(`\ufeff${text}`, 'utf16le')],
    ['Windows-1252', (text: string) => Buffer.from(text, 'latin1')],
  ])('reads %s', async (_, encode) => {
    const line = 'café\t1\n'
    const { sheet, total } = await whole(file(new Uint8Array(encode(line.repeat(TEXT_LIMIT / 4)))))
    expect(total).toBe(TEXT_LIMIT / 4)
    expect(sheet.rows[0]).toEqual(['café', '1'])
  })
})
