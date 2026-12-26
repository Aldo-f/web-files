import { readdirSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, join } from 'node:path'
import { expect, test as base, type Page } from '@playwright/test'
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import { PDFDocument } from 'pdf-lib'
import { openFiles, testFile } from './fixtures'

const TYPES: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
}
const built = readdirSync('dist/assets')

/** Serves the built site, and can publish it again as if every part of it was changed. */
class Site {
  private version = 1
  private missing = ''
  /** The folder with the site. Other folders have another copy, which is never updated. */
  private folder = '/'
  private readonly server: Server = createServer(({ url = '/' }, response) => {
    const path = decodeURIComponent(new URL(url, 'http://localhost').pathname)
    const isUpdated = path.startsWith(this.folder)
    const inFolder = path.replace(/^\/copy-\w+(?=\/)/, '')
    const file = inFolder === '/' ? '/index.html' : inFolder
    const original = built.find((name) => `/assets/${isUpdated ? this.renamed(name) : name}` === file)
    const isAsset = file.startsWith('/assets/')
    response.setHeader('cache-control', 'no-store')
    if ((isAsset && !original) || (this.missing && file.includes(this.missing))) {
      return response.writeHead(404).end()
    }
    const bytes = readFileSync(join('dist', original ? `assets/${original}` : file))
    response.setHeader('content-type', TYPES[extname(file)] ?? 'application/octet-stream')
    response.end(isUpdated && extname(file) in TYPES ? this.update(bytes.toString('utf8')) : bytes)
  })

  async open() {
    await new Promise<void>((done) => this.server.listen(0, 'localhost', done))
    return `http://localhost:${(this.server.address() as AddressInfo).port}/`
  }

  close() {
    this.server.closeAllConnections()
    this.server.close()
  }

  /** `missing` leaves out a file, as in an update that went wrong. */
  publish(version: number, missing = '', folder = '/') {
    this.folder = folder
    this.version = version
    this.missing = missing
  }

  private renamed = (name: string) =>
    this.version === 1 ? name : name.replace(/(\.\w+)$/, `v${this.version}$1`)

  private update(text: string) {
    const renamed = built.reduce((all, name) => all.replaceAll(name, this.renamed(name)), text)
    return renamed.replace(/(\$\{PREFIX\}\w{12})/, `$1v${this.version}`)
  }
}

const test = base.extend<{ site: Site; address: string }>({
  site: async ({}, use) => {
    const site = new Site()
    await use(site)
    site.close()
  },
  address: async ({ site }, use) => use(await site.open()),
})

/** The stored versions, with how many files each has. */
const stored = (page: Page) =>
  page.evaluate(async () => {
    const found: Record<string, number> = {}
    for (const name of await caches.keys()) {
      const version = /v(\d)$/.exec(name)?.[1] ?? '1'
      found[version] = (await (await caches.open(name)).keys()).length
    }
    return found
  })

/** Without the ones that are still loading. */
const versions = async (page: Page) =>
  Object.entries(await stored(page)).flatMap(([version, files]) => (files ? [version] : []))

async function visit(page: Page, address: string) {
  await page.addInitScript(() => {
    Object.assign(window, { showSaveFilePicker: undefined })
    localStorage.setItem('web-files-backup', 'no')
  })
  await page.goto(address)
}

async function makeZip(name: string) {
  const writer = new ZipWriter(new BlobWriter())
  await writer.add(name, new TextReader('<x/>'))
  return new Uint8Array(await (await writer.close()).arrayBuffer())
}

const PICTURE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)
/** Storing a new version takes seconds on a busy computer. */
const STORING = { timeout: 15_000 }
const MESSAGE = 'A part of Web Files can’t be loaded.'

test('a tab from before two updates says so, and keeps its work', async ({ page, context, site, address }) => {
  test.slow()
  await visit(page, address)
  await expect.poll(() => versions(page), STORING).toEqual(['1'])
  await openFiles(page, testFile('notes.txt', 'old'))
  await page.getByRole('textbox', { name: 'Contents of notes.txt' }).fill('new')
  await page.getByRole('button', { name: 'Save', exact: true }).click()

  for (const version of [2, 3]) {
    site.publish(version)
    const visitor = await context.newPage()
    await visit(visitor, address)
    await expect.poll(() => versions(visitor), STORING).toEqual([String(version - 1), String(version)])
  }

  const pdf = await PDFDocument.create()
  pdf.addPage()
  const files = [
    testFile('photo.png', PICTURE),
    testFile('letter.docx', await makeZip('word/document.xml')),
    testFile('sheet.xlsx', await makeZip('xl/worksheets/sheet1.xml')),
    testFile('paper.pdf', await pdf.save()),
    testFile('box.7z', 'anything'),
  ]
  for (const file of files) {
    await openFiles(page, file)
    if (file.name === 'paper.pdf') await page.getByRole('button', { name: 'Edit pages' }).click()
    await expect(page.getByText(MESSAGE).last()).toBeVisible()
    const shown = page.locator('main, section, [aria-live]')
    for (const wrong of ['damaged', 'doesn’t allow this file name']) {
      await expect(shown.filter({ hasText: wrong })).toHaveCount(0)
    }
    await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible()
    await page.getByRole('button', { name: 'Dismiss' }).click()
  }

  await openFiles(page, files[4]!)
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download edited files' }).click()
  expect(readFileSync(await (await download).path(), 'utf8')).toBe('new')
  await page.getByRole('button', { name: 'Yes, it’s there' }).click()
  await openFiles(page, files[4]!)
  await page.getByRole('button', { name: 'Reload' }).click()
  await openFiles(page, files[0]!)
  await expect(page.getByRole('button', { name: 'Rotate right' })).toBeVisible()
})

test('a tab without its text editor says so', async ({ page, site, address }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'serviceWorker', { value: undefined }))
  await visit(page, address)
  site.publish(2)
  await openFiles(page, testFile('notes.txt', 'text'))
  await expect(page.locator('section').getByText(MESSAGE)).toBeVisible()
})

test('a failed update leaves the stored versions alone', async ({ page, context, site, address }) => {
  await visit(page, address)
  await expect.poll(() => versions(page), STORING).toEqual(['1'])
  const before = await stored(page)

  site.publish(2, 'favicon.svg')
  const failing = await context.newPage()
  await visit(failing, address)
  const installs = () =>
    failing.evaluate(async () => {
      const { installing, waiting } = (await navigator.serviceWorker.getRegistration())!
      return !!installing || !!waiting
    })
  await failing.evaluate(async () => (await navigator.serviceWorker.getRegistration())!.update().catch(() => {}))
  await expect.poll(installs).toBe(false)
  expect(await stored(failing)).toEqual(before)

  site.publish(3)
  const visitor = await context.newPage()
  await visit(visitor, address)
  await expect.poll(() => versions(visitor), STORING).toEqual(['1', '3'])
})

test('another copy on the same address keeps working offline', async ({ page, context, site, address }) => {
  await visit(page, `${address}copy-a/`)
  await expect.poll(() => versions(page), STORING).toEqual(['1'])
  for (const version of [1, 2, 3]) {
    site.publish(version, '', '/copy-b/')
    const visitor = await context.newPage()
    await visit(visitor, `${address}copy-b/`)
    await expect.poll(() => versions(visitor), STORING).toContain(String(version))
    // Only then are old versions removed.
    const isActive = () =>
      visitor.evaluate(async () => (await navigator.serviceWorker.ready).active?.state === 'activated')
    await expect.poll(isActive).toBe(true)
    await visitor.close()
  }
  site.close()
  await page.reload()
  await expect(page.getByRole('button', { name: 'Open files', exact: true })).toBeVisible()
})
