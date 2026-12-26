import { expect, openFiles, test, testFile } from './fixtures'

const MESSAGE = [
  'From: =?utf-8?B?UmVuw6k=?= <rene@example.com>',
  'To: ann@example.com',
  'Subject: Your bill',
  'Date: Thu, 24 Dec 2026 10:00:00 +0100',
  'Content-Type: multipart/mixed; boundary=b',
  '',
  '--b',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<p>See the <a href="https://evil.example.com/x">bank</a></p><img src="https://track.example.com/pixel.png">',
  '--b',
  'Content-Disposition: attachment; filename="note.txt"',
  '',
  'Pay before Friday',
  '--b',
  'Content-Disposition: attachment; filename="invoice.pdf.exe"',
  '',
  'x',
  '--b--',
].join('\r\n')

test('shows a saved email and opens its attachments', async ({ page, baseURL }) => {
  const outside: string[] = []
  page.on('request', (request) => {
    if (!/^(data|blob):/.test(request.url()) && !request.url().startsWith(new URL(baseURL!).origin)) outside.push(request.url())
  })
  await page.goto('./')
  await openFiles(page, testFile('bill.eml', MESSAGE), testFile('other.txt', 'a'))
  await page.getByRole('button', { name: 'bill.eml', exact: true }).click()
  await expect(page.getByText('René <rene@example.com>')).toBeVisible()
  await expect(page.getByText('See the bank (https://evil.example.com/x)')).toBeVisible()
  await expect(page.getByText('Pictures from the internet are left out')).toBeVisible()
  const attachments = page.getByRole('region', { name: 'Attachments' })
  await expect(attachments.getByRole('listitem').filter({ hasText: 'invoice.pdf.exe' })).toContainText('Dangerous')
  await attachments.getByRole('button', { name: 'note.txt' }).click()
  await expect(page.getByRole('textbox', { name: 'Contents of note.txt' })).toHaveContents('Pay before Friday')
  await expect(page.getByRole('button', { name: 'Extract all' })).toBeVisible()
  expect(outside).toEqual([])
})
