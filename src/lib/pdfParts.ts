const NAME = /[^/]+$/

/** Decoders for scans, and the two fonts with only signs. Each loads when a PDF needs it. */
const PARTS = import.meta.glob<string>(
  [
    '/node_modules/pdfjs-dist/wasm/{jbig2,openjpeg}.wasm',
    '/node_modules/pdfjs-dist/standard_fonts/{FoxitSymbol,FoxitDingbats}.pfb',
  ],
  { query: '?url&inline', import: 'default' },
)

const find = <T>(files: Record<string, T>, name: string) =>
  Object.entries(files).find(([path]) => NAME.exec(path)?.[0] === name)?.[1]

async function dataAddress(name: string): Promise<string | undefined> {
  if (name.endsWith('.bcmap')) return find((await import('./pdfCmaps')).CMAPS, name)
  return find(PARTS, name)?.()
}

/**
 * Gives PDF.js the parts that it normally downloads. They are inside the scripts of the site,
 * because the page can't send requests, not even to itself.
 */
export class PdfParts {
  async fetch({ filename }: { filename: string }): Promise<Uint8Array> {
    const address = await dataAddress(filename)
    if (!address) throw new Error(`${filename} is not included`)
    return Uint8Array.from(atob(address.slice(address.indexOf(',') + 1)), (character) => character.charCodeAt(0))
  }
}
