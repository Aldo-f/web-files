import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'

const FOLDER = dirname(fileURLToPath(import.meta.url))
const MODULES = join(FOLDER, '../node_modules')
/** The texts for 7-Zip name a version, with the address of its source code. */
const SEVEN_ZIP_VERSION = '1.2.0'
/** The same for the photos of iPhones. */
const LIBHEIF_VERSION = '1.23.7'

const own = (name: string) => readFileSync(join(FOLDER, name), 'utf8')
const installed = (name: string) => readFileSync(join(MODULES, name), 'utf8')
/** The C code in hash-wasm has its notices at the top of each file. */
const firstComment = (name: string) => /\/\*[\s\S]*?\*\//.exec(installed(name))![0]

/** Code from others inside a package, which the license file of that package leaves out. */
const INSIDE: { in: RegExp; name: string; texts: () => string[] }[] = [
  {
    in: /\/7z-wasm\//,
    name: '7-Zip and unRAR, in 7z-wasm',
    texts: () => [
      own('7zip.txt'), own('7zip-24.09.txt'), installed('7z-wasm/unRarLicense.txt'),
      own('lgpl-2.1.txt'), own('emscripten.txt'), own('musl.txt'),
    ],
  },
  {
    in: /\/libheif-js\//,
    name: 'libheif and libde265, in libheif-js',
    texts: () => [own('libheif.txt'), installed('libheif-js/libheif-wasm/LICENSE'), own('emscripten.txt'), own('musl.txt')],
  },
  {
    in: /\/@zip\.js\/zip\.js\//,
    name: 'zlib-streams and zlib, in @zip.js/zip.js',
    texts: () => [own('zlib-streams.txt'), own('emscripten.txt')],
  },
  {
    in: /\/hash-wasm\//,
    name: 'MD5, SHA-1, SHA-256 and SHA-512, in hash-wasm',
    texts: () => ['md5', 'sha1', 'sha256', 'sha512'].map((name) => firstComment(`hash-wasm/src/${name}.c`)),
  },
  {
    in: /\/jszip\//,
    name: 'lie, immediate and setimmediate, in jszip',
    texts: () => ['lie/license.md', 'immediate/LICENSE.txt', 'setimmediate/LICENSE.txt'].map(installed),
  },
  { in: /\/read-excel-file\/.*saxen/, name: 'saxen, in read-excel-file', texts: () => [installed('saxen/LICENSE')] },
  {
    in: /\/@pdf-lib\/standard-fonts\//,
    name: 'Adobe font metrics, in @pdf-lib/standard-fonts',
    texts: () => [own('adobe-font-metrics.txt')],
  },
  {
    in: /\/pdfjs-dist\/wasm\/jbig2/,
    name: 'JBIG2 and fax decoder from PDFium, in pdfjs-dist',
    texts: () => ['PDFJS_JBIG2', 'JBIG2'].map((name) => installed(`pdfjs-dist/wasm/LICENSE_${name}`)),
  },
  {
    in: /\/pdfjs-dist\/wasm\/openjpeg/,
    name: 'OpenJPEG, in pdfjs-dist',
    texts: () => ['PDFJS_OPENJPEG', 'OPENJPEG'].map((name) => installed(`pdfjs-dist/wasm/LICENSE_${name}`)),
  },
  {
    in: /\/pdfjs-dist\/wasm\/qcms/,
    name: 'qcms, in pdfjs-dist',
    texts: () => ['PDFJS_QCMS', 'QCMS'].map((name) => installed(`pdfjs-dist/wasm/LICENSE_${name}`)),
  },
  {
    in: /\/pdfjs-dist\/wasm\/quickjs/,
    name: 'QuickJS, in pdfjs-dist',
    texts: () => ['PDFJS_QUICKJS', 'QUICKJS'].map((name) => installed(`pdfjs-dist/wasm/LICENSE_${name}`)),
  },
  {
    in: /\/pdfjs-dist\/standard_fonts\/Foxit/,
    name: 'Foxit fonts, in pdfjs-dist',
    texts: () => [installed('pdfjs-dist/standard_fonts/LICENSE_FOXIT')],
  },
  {
    in: /\/pdfjs-dist\/standard_fonts\/Liberation/,
    name: 'Liberation fonts, in pdfjs-dist',
    texts: () => [installed('pdfjs-dist/standard_fonts/LICENSE_LIBERATION')],
  },
  {
    in: /\/pdfjs-dist\/cmaps\//,
    name: 'Adobe character maps, in pdfjs-dist',
    texts: () => [installed('pdfjs-dist/cmaps/LICENSE')],
  },
]

const LINE = '='.repeat(80)
const section = (name: string, texts: string[]) =>
  [LINE, name, LINE, '', texts.map((text) => text.trim()).join(`\n\n${'-'.repeat(80)}\n\n`), ''].join('\n')

/** Without a license file the build stops, so a new package is never shipped without its notice. */
function packageSection(folder: string): string {
  const { name, version, license } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))
  if (name === '7z-wasm' && version !== SEVEN_ZIP_VERSION) {
    throw new Error(`Check the version numbers and texts in licenses/ for 7z-wasm ${version}`)
  }
  if (name === 'libheif-js' && version !== LIBHEIF_VERSION) {
    throw new Error(`Check the version numbers and texts in licenses/ for libheif-js ${version}`)
  }
  const file = readdirSync(folder).find((item) => /^(licen[sc]e|copying)/i.test(item))
  if (!file) throw new Error(`${name} has no license file. Add its text in licenses/plugin.ts`)
  const title = `${name} ${version} (${license})\nhttps://www.npmjs.com/package/${name}/v/${version}`
  return section(title, [readFileSync(join(folder, file), 'utf8')])
}

export function licenseText(ids: Iterable<string>): string {
  const paths = [...ids].map((id) => id.replace(/^\0/, '').replaceAll('\\', '/').replace(/\?.*$/, ''))
  const folders = paths.flatMap((path) => /^.*\/node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/.exec(path)?.[0] ?? [])
  const packages = [...new Set(folders)].filter((folder) => existsSync(join(folder, 'package.json'))).sort()
  const inside = INSIDE.filter((part) => paths.some((path) => part.in.test(path)))
  return [
    'Web Files uses the software of others that is listed here, with its licenses.\n',
    ...packages.map(packageSection),
    ...inside.map(({ name, texts }) => section(name, texts())),
  ].join('\n')
}

/** Adds one file with the notices of everything in the build, also of what is in the workers. */
export function licenses(): { main: Plugin; worker: Plugin } {
  const used = new Set<string>()
  const collect: Plugin['renderChunk'] = (_, chunk) => {
    for (const id of chunk.moduleIds) used.add(id)
    return null
  }
  return {
    worker: { name: 'licenses-worker', apply: 'build', renderChunk: collect },
    main: {
      name: 'licenses',
      apply: 'build',
      enforce: 'post',
      renderChunk: collect,
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'licenses.txt', source: licenseText(used) })
      },
    },
  }
}
