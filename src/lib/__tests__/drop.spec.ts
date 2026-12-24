// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { takeDropped } from '../drop'
import type { Entry } from '../folders'
import type { JobOptions } from '../operations'

type Tree = { [name: string]: string | Error | Tree }

/** Like the entries of a browser, which hand out a folder in parts. An error is given on reading. */
function dropEntry(name: string, content: string | Error | Tree): FileSystemEntry {
  if (typeof content === 'string' || content instanceof Error) {
    const file = (resolve: (file: File) => void, reject: (error: Error) => void) =>
      typeof content === 'string' ? resolve(new File([content], name)) : reject(content)
    return { name, isDirectory: false, file } as unknown as FileSystemEntry
  }
  const createReader = () => {
    const parts = Object.entries(content).map((child) => [dropEntry(...child)])
    return { readEntries: (resolve: (part: FileSystemEntry[]) => void) => resolve(parts.shift() ?? []) }
  }
  return { name, isDirectory: true, createReader } as unknown as FileSystemEntry
}

const drop = (tree: Tree, options?: JobOptions) =>
  takeDropped({
    items: Object.entries(tree).map((item) => ({ webkitGetAsEntry: () => dropEntry(...item) })),
  } as unknown as DataTransfer)(options)

async function contents(entries: Entry[], path = ''): Promise<Record<string, string>> {
  const found: Record<string, string> = {}
  for (const entry of entries) {
    if (entry.kind === 'file') found[path + entry.name] = await (await entry.read()).text()
    else Object.assign(found, await contents(await (await entry.open()).list(), `${path}${entry.name}/`))
  }
  return found
}

describe('dropped files', () => {
  it('are read with their folders', async () => {
    const { entries, failures } = await drop({ 'a.txt': 'a', sub: { 'b.txt': 'b', deep: { 'c.txt': 'c' } } })
    expect(await contents(entries)).toEqual({ 'a.txt': 'a', 'sub/b.txt': 'b', 'sub/deep/c.txt': 'c' })
    expect(failures).toEqual([])
  })

  it('are kept when others can not be read, and those are named', async () => {
    const locked = new DOMException('locked', 'NotReadableError')
    const { entries, failures } = await drop({ 'x.txt': locked, bad: { 'a.txt': 'a', deep: { 'b.txt': locked, 'c.txt': 'c' } } })
    expect(await contents(entries)).toEqual({ 'bad/a.txt': 'a', 'bad/deep/c.txt': 'c' })
    expect(failures.map(({ name }) => name).sort()).toEqual(['bad/deep/b.txt', 'x.txt'])
    expect(failures[0]!.reason).toContain('another program is using it')
  })

  it('stop being read after Stop', async () => {
    const controller = new AbortController()
    const seen: string[] = []
    const onProgress = ({ name }: { name: string }) => {
      seen.push(name)
      if (name === 'sub/b.txt') controller.abort()
    }
    const reading = drop({ sub: { 'a.txt': 'a', 'b.txt': 'b', 'c.txt': 'c' } }, { signal: controller.signal, onProgress })
    await expect(reading).rejects.toThrow('aborted')
    expect(seen).toEqual(['sub/a.txt', 'sub/b.txt'])
  })
})
