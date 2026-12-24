import { expect, it } from 'vitest'
import { hasPdfViewer } from '../pdfViewer'

const CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36'
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:162.0) Gecko/20100101 Firefox/162.0'
const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
const GNOME_WEB = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'

it.each([
  ['Chrome', CHROME, true, true],
  ['Chrome with the viewer off', CHROME, false, false],
  ['Firefox', FIREFOX, true, true],
  ['Safari', SAFARI, true, true],
  ['GNOME Web', GNOME_WEB, true, false],
])('knows whether %s can show a PDF', (_, userAgent, pdfViewerEnabled, expected) => {
  expect(hasPdfViewer({ userAgent, pdfViewerEnabled })).toBe(expected)
})
