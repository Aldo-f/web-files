// @vitest-environment node
import { PDFDocument, type SecurityOptions } from '@cantoo/pdf-lib'
import { PDFDocument as Reader, PDFName } from 'pdf-lib'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { describe, expect, it } from 'vitest'
import { findLock, protectAgain, protectPdf, unlockPdf } from '../pdfLock'

const ALGORITHMS = ['AES-256', 'AES-128', 'RC4-128', 'RC4-40'] as const

async function makePdf(options?: SecurityOptions) {
  const doc = await PDFDocument.create()
  doc.setTitle('Letter')
  doc.addPage([300, 200]).drawText('Hello')
  if (options) doc.encrypt({ allowWeakCryptography: true, ...options })
  return new File([(await doc.save()) as Uint8Array<ArrayBuffer>], 'a.pdf')
}

/** Reads it with another program than the one that made it. */
async function readWith(file: File, password?: string) {
  const task = getDocument({ data: new Uint8Array(await file.arrayBuffer()), password, verbosity: 0 })
  try {
    const doc = await task.promise
    const { items } = await (await doc.getPage(1)).getTextContent()
    return { text: items.map((item) => ('str' in item ? item.str : '')).join(''), rights: await doc.getPermissions() }
  } catch (error) {
    return { problem: (error as Error).name }
  } finally {
    await task.destroy()
  }
}

/** The library of the app itself, which refuses everything that looks protected. */
const titleInApp = async (file: File) => (await Reader.load(await file.arrayBuffer())).getTitle()

describe.each(ALGORITHMS)('a PDF with %s', (algorithm) => {
  const permissions = { modifying: true, printing: true }

  it('opens with both passwords, and not with a wrong one', async () => {
    const file = await makePdf({ userPassword: 'open', ownerPassword: 'owner', algorithm, permissions })
    expect(await findLock(file)).toMatchObject({ asksToOpen: true, isRestricted: false })
    for (const [password, isOwner] of [['open', false], ['owner', true]] as const) {
      const { file: plain, key } = await unlockPdf(file, password)
      expect(key.isOwner, password).toBe(isOwner)
      expect(await titleInApp(plain)).toBe('Letter')
      expect(await readWith(plain)).toEqual({ text: 'Hello', rights: null })
      expect(await findLock(plain)).toBeNull()
    }
    for (const wrong of ['nope', '', 'Open']) await expect(unlockPdf(file, wrong), wrong).rejects.toMatchObject({ problem: 'wrong' })
  })

  it('keeps the limits of the author for who doesn’t know the owner password', async () => {
    const limited = await makePdf({ userPassword: 'open', ownerPassword: 'owner', algorithm, permissions: {} })
    await expect(unlockPdf(limited, 'open')).rejects.toMatchObject({ problem: 'notOwner' })
    expect((await unlockPdf(limited, 'owner')).key.isOwner).toBe(true)

    const free = await makePdf({ ownerPassword: 'owner', algorithm, permissions: {} })
    expect(await findLock(free)).toMatchObject({ asksToOpen: false, isRestricted: true })
    await expect(unlockPdf(free, '')).rejects.toMatchObject({ problem: 'notOwner' })
    await expect(unlockPdf(free, 'nope')).rejects.toMatchObject({ problem: 'wrong' })
    expect((await unlockPdf(free, 'owner')).key.isOwner).toBe(true)
  })

  it('is protected again after a change', async () => {
    const file = await makePdf({ userPassword: 'open', ownerPassword: 'owner', algorithm, permissions })
    const { file: plain, key } = await unlockPdf(file, 'open')
    const saved = await protectAgain(plain, key)
    expect(await readWith(saved)).toEqual({ problem: 'PasswordException' })
    expect(await readWith(saved, 'open')).toMatchObject({ text: 'Hello' })
    expect((await unlockPdf(saved, 'open')).key.isOwner).toBe(false)

    const free = await makePdf({ ownerPassword: 'owner', algorithm, permissions: {} })
    const changed = await unlockPdf(free, 'owner')
    const again = await protectAgain(changed.file, changed.key)
    expect(await readWith(again)).toMatchObject({ text: 'Hello' })
    await expect(unlockPdf(again, '')).rejects.toMatchObject({ problem: 'notOwner' })
    expect((await unlockPdf(again, 'owner')).key.isOwner).toBe(true)
  })
})

it('keeps smaller limits when the owner password is unknown', async () => {
  const file = await makePdf({ userPassword: 'open', ownerPassword: 'owner', permissions: { modifying: true } })
  const { file: plain, key } = await unlockPdf(file, 'open')
  expect(key.mayRemove).toBe(false)
  await expect(unlockPdf(file, 'open', true)).rejects.toMatchObject({ problem: 'notOwner' })
  expect((await unlockPdf(file, 'owner', true)).key.mayRemove).toBe(true)
  const COPYING = 16
  const { rights } = await readWith(await protectAgain(plain, key), 'open')
  expect(rights).not.toContain(COPYING)
})

it('protects a file for archives, which then is a normal PDF', async () => {
  const doc = await Reader.create()
  doc.setTitle('Letter')
  doc.addPage()
  const note = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"><pdfaid:part>2</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></rdf:Description></rdf:RDF></x:xmpmeta>'
  doc.catalog.set(PDFName.of('Metadata'), doc.context.register(doc.context.stream(note, { Type: 'Metadata', Subtype: 'XML' })))
  const file = new File([(await doc.save()) as Uint8Array<ArrayBuffer>], 'a.pdf')
  const made = await protectPdf(file, 'geheim')
  expect(await readWith(made)).toEqual({ problem: 'PasswordException' })
  expect(await titleInApp((await unlockPdf(made, 'geheim')).file)).toBe('Letter')
})

it('protects a PDF with a password, also with letters such as é', async () => {
  for (const password of ['geheim', 'café 日本']) {
    const file = await protectPdf(await makePdf(), password)
    expect(await readWith(file)).toEqual({ problem: 'PasswordException' })
    expect(await readWith(file, password)).toMatchObject({ text: 'Hello' })
    expect(new TextDecoder('latin1').decode(await file.arrayBuffer())).not.toContain('Hello')
    expect(await titleInApp((await unlockPdf(file, password)).file)).toBe('Letter')
  }
})

it('finds no lock in a normal PDF, and says when a file is damaged', async () => {
  expect(await findLock(await makePdf())).toBeNull()
  await expect(findLock(new File(['no pdf'], 'a.pdf'))).rejects.toMatchObject({ problem: 'damaged' })
})
