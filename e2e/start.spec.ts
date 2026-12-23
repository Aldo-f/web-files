import { type Page } from '@playwright/test'
import { expect, test } from './fixtures'

const HELP = 'Web Files needs JavaScript and a recent version of Edge, Chrome, Firefox or Safari.'

const saysWhatIsNeeded = async (page: Page) => {
  await page.goto('./')
  await expect(page.getByText(HELP)).toBeVisible()
}

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false })
  test('says what is needed', async ({ page }) => saysWhatIsNeeded(page))
})

test('says what is needed when the script can’t be read', async ({ page, problems }) => {
  await page.route('**/assets/*.js', (route) => route.fulfill({ contentType: 'text/javascript', body: 'const = 1' }))
  await saysWhatIsNeeded(page)
  // The error itself is expected here.
  expect(problems.splice(0)).toHaveLength(1)
})

test('says what is needed when a function is missing at the start', async ({ page, problems }) => {
  await page.addInitScript(() => Object.assign(Array.prototype, { at: undefined }))
  await saysWhatIsNeeded(page)
  // The error itself is expected here.
  expect(problems.splice(0)).toHaveLength(1)
})

test('starts without that text', async ({ page }) => {
  await page.goto('./')
  await expect(page.getByRole('button', { name: 'Open files' })).toBeVisible()
  await expect(page.getByText(HELP)).toHaveCount(0)
})
