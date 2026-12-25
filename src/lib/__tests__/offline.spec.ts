// @vitest-environment node
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'vite'
import { afterEach, beforeEach, expect, it } from 'vitest'

let publicDir: string

beforeEach(() => {
  publicDir = mkdtempSync(join(tmpdir(), 'web-files-'))
  cpSync('public', publicDir, { recursive: true })
})
afterEach(() => rmSync(publicDir, { recursive: true }))

/** The service worker of a real build, without writing anything to `dist`. */
async function buildWorker() {
  const result = await build({ publicDir, logLevel: 'silent', build: { write: false } })
  const { output } = [result].flat()[0] as { output: { fileName: string; source?: unknown }[] }
  return String(output.find(({ fileName }) => fileName === 'sw.js')!.source)
}

it('gives a new version when only a file in public/ changes', { timeout: 120_000 }, async () => {
  const worker = await buildWorker()
  expect(worker).toContain('favicon.svg')
  // The program for .heic photos is large, so it isn't stored at the first visit.
  expect(worker).toMatch(/LATER = \["assets\/heic\.worker[^"]*\.js"\]/)
  expect(/FILES = .*/.exec(worker)![0]).not.toContain('heic')
  expect(await buildWorker()).toBe(worker)
  writeFileSync(join(publicDir, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  expect(await buildWorker()).not.toBe(worker)
})
