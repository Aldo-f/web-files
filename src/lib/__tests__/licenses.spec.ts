// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { licenseText } from '../../../licenses/plugin'

const at = (path: string) => `C:\\web-files\\node_modules\\${path}`.replace('C:\\web-files', process.cwd())

it('has the notices of 7-Zip, unRAR and the LGPL, and says where the source code is', () => {
  const text = licenseText([`${process.cwd()}/vendor/7-zip/7zz.js`])
  const version = /^VERSION=(.*)$/m.exec(readFileSync('vendor/7-zip/build.sh', 'utf8'))![1]
  expect(text).toContain(`7-Zip ${version} and unRAR\n`)
  expect(text).toContain('Copyright (C) 1999-2026 Igor Pavlov')
  expect(text).toContain('Copyright (c) 2015-2016, Apple Inc.')
  expect(text).toContain('not be used to develop a RAR (WinRAR) compatible archiver')
  expect(text).toContain('GNU LESSER GENERAL PUBLIC LICENSE')
  expect(text).toContain(`https://github.com/ip7z/7zip/releases/tag/${version}`)
})

it('has the notices of libheif, and says where the source code is', () => {
  const text = licenseText([at('libheif-js/libheif-wasm/libheif-bundle.mjs')])
  for (const notice of ['libheif-js 1.23.7 (LGPL-3.0)', 'libde265', 'GNU GENERAL PUBLIC LICENSE', 'https://github.com/strukturag/libheif']) {
    expect(text).toContain(notice)
  }
})

it('adds the notices of parts of PDF.js only when they are in the site', () => {
  const scans = licenseText([
    at('pdfjs-dist/build/pdf.mjs'),
    at('pdfjs-dist/wasm/jbig2.wasm?url&inline'),
    at('pdfjs-dist/wasm/openjpeg.wasm?url&inline'),
    at('pdfjs-dist/standard_fonts/FoxitSymbol.pfb?url&inline'),
    at('pdfjs-dist/cmaps/H.bcmap?url&inline'),
  ])
  for (const notice of ['The PDFium Authors', 'Universite catholique de Louvain', 'Foxit fonts', 'Adobe Systems Incorporated']) {
    expect(scans).toContain(notice)
  }
  expect(scans).not.toMatch(/QuickJS|LIBERATION/)
  expect(licenseText([at('pdfjs-dist/build/pdf.mjs')])).not.toMatch(/PDFium|Louvain|Foxit/)
})

it('leaves out code that is not a package', () => {
  expect(licenseText([`${process.cwd()}/src/main.ts`, '\0vite/preload-helper.js'])).not.toContain('====')
})
