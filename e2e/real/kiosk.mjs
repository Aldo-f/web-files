// Edge and Chrome as a kiosk: a window without tabs, an address bar or a way back.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { check, finish, note, until } from './report.mjs'

const [address] = process.argv.slice(2)

/** Playwright gives a page a size of its own, and then the browser isn't really full screen. */
const open = (channel, args) =>
  chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'kiosk-')), { channel, headless: false, viewport: null, locale: 'en-US', args })

for (const channel of ['msedge', 'chrome']) {
  const kiosk = await open(channel, ['--kiosk', ...(channel === 'msedge' ? ['--edge-kiosk-type=fullscreen'] : [])])
  const page = kiosk.pages()[0] ?? (await kiosk.waitForEvent('page'))
  await page.goto(address)
  note(`${channel} ${kiosk.browser()?.version() ?? ''}`)
  const isFullScreen = () => page.evaluate(() => matchMedia('(display-mode: fullscreen)').matches)
  check(`${channel}: the browser says that a kiosk is full screen`, await until(isFullScreen))
  await until(async () => (await page.getByRole('button', { name: /^Copy address/ }).count()) > 0)
  const links = await page.locator('a[href]').evaluateAll((all) => all.filter((link) => link.checkVisibility()).map((link) => link.href))
  check(`${channel}: a kiosk has no links to another page`, !links.length, links.join(', '))
  check(`${channel}: the address is shown as text`, await page.getByText('https://github.com/KobeBrandt/web-files').isVisible())
  // After a click it is called "Copied", so not by name.
  const buttons = await page.locator('.full-screen').getByRole('button').all()
  for (const button of buttons) await button.click()
  check(`${channel}: every address has a button to copy it`, buttons.length === 2)
  check(`${channel}: the app is still the only page`, kiosk.pages().length === 1 && page.url() === address, page.url())
  await kiosk.close()

  const ordinary = await open(channel, [])
  const tab = ordinary.pages()[0] ?? (await ordinary.newPage())
  await tab.goto(address)
  const opening = ordinary.waitForEvent('page')
  await tab.getByRole('link', { name: 'Licenses' }).click()
  await opening
  check(`${channel}: in an ordinary window a link opens a new tab`, ordinary.pages().length === 2 && tab.url() === address)
  check(`${channel}: also the one to the source code`, (await tab.getByRole('link', { name: 'Source code on GitHub' }).getAttribute('target')) === '_blank')
  await ordinary.close()
}
finish('Kiosk mode')
