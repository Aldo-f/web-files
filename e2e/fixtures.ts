import { test as base, expect as baseExpect, type Locator, type Page } from '@playwright/test'

/** The whole text of the text editor. Only the lines in view are on the page. */
export const contentsOf = (editor: Locator) =>
  editor.evaluate((element) => {
    type Drawn = { root: { view: { state: { doc: { toString(): string } } } } }
    return (element as unknown as { cmTile: Drawn }).cmTile.root.view.state.doc.toString()
  })

export const expect = baseExpect.extend({
  /** As `toHaveValue`, for the text editor. */
  async toHaveContents(editor: Locator, expected: string | RegExp, options?: { timeout?: number }) {
    const text = baseExpect.poll(() => contentsOf(editor).catch(() => null), options)
    const check = this.isNot ? text.not : text
    let message = ''
    try {
      await (typeof expected === 'string' ? check.toBe(expected) : check.toMatch(expected))
    } catch (error) {
      message = (error as Error).message
    }
    return { pass: this.isNot ? !!message : !message, message: () => message }
  },
})

/** Every test also fails on an error in the page, or a request to another site. */
export const test = base.extend<{ problems: string[]; answersBackup: boolean }>({
  /** Otherwise the first save asks whether this is the person's own PC. */
  answersBackup: [true, { option: true }],
  problems: [
    async ({ page, baseURL, answersBackup }, use) => {
      const problems: string[] = []
      // A test can't use the save dialog of the system, so files are downloaded as in Firefox.
      await page.addInitScript(() => Object.assign(window, { showSaveFilePicker: undefined }))
      if (answersBackup) await page.addInitScript(() => localStorage.setItem('web-files-backup', 'no'))
      page.on('pageerror', (error) => problems.push(error.message))
      page.on('console', (message) => {
        if (message.type() === 'error') {
          problems.push(message.text())
        }
      })
      page.on('request', (request) => {
        const url = request.url()
        if (/^(https?|wss?):/.test(url) && !url.startsWith(baseURL!)) problems.push(`Request to ${url}`)
      })
      await use(problems)
      expect(problems).toEqual([])
    },
    { auto: true },
  ],
})

export interface TestFile {
  name: string
  mimeType: string
  buffer: Buffer
}

export const testFile = (name: string, content: string | Uint8Array): TestFile => ({
  name,
  mimeType: 'application/octet-stream',
  buffer: Buffer.from(content as string),
})

/** A .tar with these files, in this order. Its folders are only in the paths. */
export function makeTar(files: [path: string, content: string][]): Buffer {
  const blocks = files.flatMap(([path, content]) => {
    const body = Buffer.from(content)
    const header = Buffer.alloc(512)
    const octal = (value: number, length: number) => value.toString(8).padStart(length, '0')
    header.write(path)
    header.write('0000644', 100)
    header.write(octal(body.length, 11), 124)
    header.write(octal(0, 11), 136)
    header.write(' '.repeat(8) + '0', 148)
    header.write('ustar\x0000', 257)
    header.write(`${octal(header.reduce((sum, byte) => sum + byte, 0), 6)}\0`, 148)
    return [header, body, Buffer.alloc((512 - (body.length % 512)) % 512)]
  })
  return Buffer.concat([...blocks, Buffer.alloc(1024)])
}

/** Takes made-up files, or the paths of real ones on this PC. */
export async function openFiles(page: Page, ...files: TestFile[] | string[]) {
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Open files' }).first().click()
  await (await chooser).setFiles(files as TestFile[] | string[])
}

/** Does something with the ticked files. Without room for every action, some are under "More". */
export async function chooseAction(page: Page, name: string) {
  await page.getByRole('button', { name: 'Clear selection' }).waitFor()
  const action = page.getByRole('button', { name, exact: true })
  if (!(await action.isVisible())) await page.getByRole('button', { name: 'More', exact: true }).click()
  await action.click()
}
