import { readFile } from 'node:fs/promises'
import { PDFDocument, type SecurityOptions } from '@cantoo/pdf-lib'
import type { Page } from '@playwright/test'
import { PDFDocument as Reader } from 'pdf-lib'
import { chooseAction, expect, openFiles, test, testFile } from './fixtures'

async function makePdf(pages: number, options?: SecurityOptions) {
  const doc = await PDFDocument.create()
  for (let page = 0; page < pages; page++) doc.addPage([300, 200]).drawText(`Page ${page + 1}`)
  if (options) doc.encrypt(options)
  return Buffer.from(await doc.save())
}
const EVERYTHING = {
  modifying: true, printing: 'highResolution', copying: true, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: true,
} as const
const locked = (pages = 2, permissions: SecurityOptions['permissions'] = EVERYTHING) =>
  makePdf(pages, { userPassword: 'open', ownerPassword: 'owner', permissions })

const dialog = (page: Page, name: string | RegExp) => page.getByRole('dialog', { name })
const asksPassword = (page: Page, file = 'pay.pdf') => dialog(page, `${file} has a password`)

async function type(page: Page, password: string, file?: string) {
  await asksPassword(page, file).getByRole('textbox', { name: 'Password' }).fill(password)
  await asksPassword(page, file).getByRole('button', { name: 'Unlock' }).click()
}

async function openPdf(page: Page, contents: Buffer) {
  await openFiles(page, testFile('pay.pdf', contents))
  await page.getByRole('button', { name: 'pay.pdf', exact: true }).first().click()
  await expect(page.getByRole('button', { name: 'Edit pages' })).toBeVisible()
}

async function download(page: Page, name: string) {
  const box = page.locator('[data-row]').filter({ hasText: name }).getByRole('checkbox')
  await box.check()
  const downloading = page.waitForEvent('download')
  await page.locator('.bar').getByRole('button', { name: 'Download', exact: true }).click()
  return readFile(await (await downloading).path())
}

const countWith = async (bytes: Buffer, password: string) => (await PDFDocument.load(bytes, { password })).getPageCount()
const isLocked = async (bytes: Buffer) => (await Reader.load(bytes, { ignoreEncryption: true })).isEncrypted

test.beforeEach(({ page }) => page.goto('./'))

test('edits a PDF with a password, and keeps that when saving', async ({ page }) => {
  await openPdf(page, await locked())
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await type(page, 'wrong')
  await expect(asksPassword(page)).toContainText('This password is wrong')
  await type(page, 'open')
  await page.getByRole('button', { name: /Page 1/ }).first().click()
  await page.getByRole('button', { name: 'Delete pages' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await dialog(page, 'Keep the password of pay.pdf?').getByRole('button', { name: 'Keep password' }).click()
  await expect(page.getByText('Saved pay.pdf in the working copy. It has a password.')).toBeVisible()
  const saved = await download(page, 'pay.pdf')
  expect(await isLocked(saved)).toBe(true)
  expect(await countWith(saved, 'open')).toBe(1)
})

test('saves without the password only when someone chooses that', async ({ page }) => {
  await openPdf(page, await locked())
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await type(page, 'open')
  await page.getByRole('button', { name: /Page 1/ }).first().click()
  await page.getByRole('button', { name: 'Delete pages' }).click()
  const save = page.getByRole('button', { name: 'Save', exact: true })
  await save.click()
  const choice = dialog(page, 'Keep the password of pay.pdf?')
  await choice.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByText(/^Saved pay\.pdf/)).toBeHidden()
  await save.click()
  await choice.getByRole('button', { name: 'Save without password' }).click()
  await expect(page.getByText('Saved pay.pdf in the working copy. It has no password.')).toBeVisible()
  const saved = await download(page, 'pay.pdf')
  expect(await isLocked(saved)).toBe(false)
  expect((await Reader.load(saved)).getPageCount()).toBe(1)
})

test('makes a copy with a password, and one without', async ({ page }) => {
  await openPdf(page, await makePdf(2))
  await page.getByRole('button', { name: 'Protect with a password' }).click()
  const protect = dialog(page, 'Protect with a password')
  await protect.getByRole('button', { name: 'Protect' }).click()
  await expect(protect).toContainText('Enter a password.')
  await protect.getByRole('textbox', { name: 'Password' }).fill('café')
  await protect.getByRole('button', { name: 'Protect' }).click()
  await expect(protect.getByRole('textbox', { name: 'Name' })).toHaveValue('pay - protected.pdf')
  await protect.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Created pay - protected.pdf. It has a password.')).toBeVisible()
  expect(await countWith(await download(page, 'pay - protected.pdf'), 'café')).toBe(2)

  await page.locator('[data-entry]').filter({ hasText: 'pay - protected.pdf' }).click()
  await page.getByRole('button', { name: 'Save without password' }).click()
  await type(page, 'café', 'pay - protected.pdf')
  await dialog(page, 'Save without password').getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText(/without password\.pdf\. It has no password\./)).toBeVisible()
})

test('combines a PDF with a password, and asks whether the result gets it', async ({ page }) => {
  await openFiles(page, testFile('pay.pdf', await locked()), testFile('plain.pdf', await makePdf(1)))
  for (const box of await page.locator('[data-row]').getByRole('checkbox').all()) await box.check()
  await chooseAction(page, 'Combine PDFs')
  const combine = page.getByRole('dialog').getByRole('button', { name: 'Combine PDFs' })
  await combine.click()
  await asksPassword(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByText('pay.pdf: This PDF is protected with a password')).toBeVisible()
  await chooseAction(page, 'Combine PDFs')
  await combine.click()
  await type(page, 'open')
  const choice = dialog(page, 'Keep the password of pay.pdf?')
  await choice.getByRole('button', { name: 'Cancel' }).click()
  await expect(choice).toBeHidden()
  await expect(page.getByText('Stopped')).toBeVisible()
  await expect(page.locator('[data-row]')).toHaveCount(2)
  await chooseAction(page, 'Combine PDFs')
  await combine.click()
  await type(page, 'open')
  await choice.getByRole('button', { name: 'Keep password' }).click()
  await expect(page.getByText('Created Combined.pdf. It has a password.')).toBeVisible()
  await expect(page.locator('[data-row]')).toHaveCount(3)
})

test('keeps the limits of the author without the owner password', async ({ page }) => {
  await openPdf(page, await makePdf(1, { ownerPassword: 'owner', permissions: {} }))
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await expect(asksPassword(page)).toContainText('its author doesn’t allow changes')
  await type(page, 'open')
  await expect(asksPassword(page)).toContainText('This password is wrong')
  await type(page, 'owner')
  await expect(page.getByRole('button', { name: /Page 1/ }).first()).toBeVisible()
})

test('loads the library only for a PDF with a password', async ({ page }) => {
  const loaded: string[] = []
  page.on('request', (request) => loaded.push(request.url()))
  const hasLibrary = () => loaded.some((url) => /pdfLock/.test(url))
  await openPdf(page, await makePdf(1))
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await expect(page.getByRole('button', { name: /Page 1/ }).first()).toBeVisible()
  expect(hasLibrary()).toBe(false)
  await page.getByRole('button', { name: 'Back to preview' }).click()
  await page.getByRole('button', { name: 'Protect with a password' }).click()
  const protect = dialog(page, 'Protect with a password')
  await protect.getByRole('textbox', { name: 'Password' }).fill('x')
  await protect.getByRole('button', { name: 'Protect' }).click()
  await protect.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText(/It has a password\./)).toBeVisible()
  expect(hasLibrary()).toBe(true)
})
