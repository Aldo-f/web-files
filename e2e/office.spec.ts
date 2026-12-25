import { BlobWriter, TextReader, Uint8ArrayReader, ZipWriter } from '@zip.js/zip.js'
import { expect, openFiles, test, testFile } from './fixtures'

const PICTURE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const URN = 'urn:oasis:names:tc:opendocument:xmlns'

async function makeOpenDocument(body: string) {
  const names = ['office', 'text', 'table', 'presentation'].map((name) => `xmlns:${name}="${URN}:${name}:1.0"`)
  const others = `xmlns:draw="${URN}:drawing:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"`
  const writer = new ZipWriter(new BlobWriter())
  await writer.add('content.xml', new TextReader(
    `<office:document-content ${names.join(' ')} ${others}><office:body>${body}</office:body></office:document-content>`,
  ))
  await writer.add('Pictures/a.png', new Uint8ArrayReader(Buffer.from(PICTURE, 'base64')))
  return new Uint8Array(await (await writer.close()).arrayBuffer())
}

test('presentations and OpenDocument files have a preview', async ({ page }) => {
  await page.goto('./')
  const picture = '<draw:frame><draw:image xlink:href="Pictures/a.png"/></draw:frame>'
  await openFiles(
    page,
    testFile('talk.odp', await makeOpenDocument(
      `<office:presentation><draw:page><draw:frame presentation:class="title"><draw:text-box><text:p>Welcome</text:p></draw:text-box></draw:frame>${picture}</draw:page></office:presentation>`,
    )),
    testFile('letter.odt', await makeOpenDocument('<office:text><text:h>Dear all</text:h></office:text>')),
    testFile('list.ods', await makeOpenDocument(
      '<office:spreadsheet><table:table table:name="List"><table:table-row><table:table-cell><text:p>007</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet>',
    )),
  )
  await page.getByRole('button', { name: 'talk.odp', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Slide 1: Welcome' })).toBeVisible()
  const image = page.locator('.document img')
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(1)
  await page.getByRole('button', { name: 'letter.odt', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Dear all' })).toBeVisible()
  await page.getByRole('button', { name: 'list.ods', exact: true }).click()
  await expect(page.getByRole('table', { name: 'List' }).getByRole('cell', { name: '007' })).toBeVisible()
})
