// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

/** Only for HTML that went through `cleanHtml`. */
const ALLOWED = ['src/components/MailPreview.vue', 'src/components/OfficePreview.vue']
const RAW_HTML = /\bv-html\b|\b(inner|outer)HTML\s*=(?!=)|\binsertAdjacentHTML\b|\bdocument\.write\b/

// The linter doesn't look in templates.
it('puts raw HTML on the page only where it is cleaned first', () => {
  const files = readdirSync('src', { recursive: true, encoding: 'utf8' })
    .map((path) => `src/${path.replaceAll('\\', '/')}`)
    .filter((path) => /\.(vue|ts)$/.test(path) && !path.includes('__tests__'))
  expect(files.length).toBeGreaterThan(50)
  expect(files.filter((path) => RAW_HTML.test(readFileSync(path, 'utf8'))).sort()).toEqual(ALLOWED)
})
