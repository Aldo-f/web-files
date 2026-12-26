import { expect, test } from './fixtures'

test('opens the licenses of the software in the site, also without a connection', async ({ page, context }) => {
  await page.goto('./')
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
    if (!navigator.serviceWorker.controller) {
      await new Promise((done) => navigator.serviceWorker.addEventListener('controllerchange', done))
    }
  })
  await context.setOffline(true)
  const opening = context.waitForEvent('page')
  await page.getByRole('link', { name: 'Licenses' }).click()
  const licenses = await opening
  // The text is long, and its end comes in last.
  await licenses.waitForLoadState()
  const text = await licenses.locator('body').innerText()
  // From the page itself, the worker for archives, the worker for PDFs, and inside packages.
  const names = ['@vue/shared', 'pdfjs-dist', 'mammoth', 'dompurify', '@zip.js/zip.js', 'read-excel-file', 'hash-wasm', 'libheif-js']
  for (const name of names) expect(text).toContain(`https://www.npmjs.com/package/${name}/v/`)
  for (const part of ['7-Zip 26.06', 'GNU LESSER GENERAL PUBLIC LICENSE', 'unRAR', 'Jean-loup Gailly', 'Nico Rehwaldt']) {
    expect(text).toContain(part)
  }
  // The site itself still opens too.
  await page.reload()
  await expect(page.getByRole('button', { name: 'Open files', exact: true })).toBeVisible()
})
