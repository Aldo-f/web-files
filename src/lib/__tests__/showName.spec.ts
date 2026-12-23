// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { currentLanguage, LANGUAGES, t, type Language } from '@/i18n'
import { showName } from '../showName'

const DISGUISED = 'invoice\u202efdp.exe'
const HEBREW = 'חשבונית.pdf'

describe('showing names', () => {
  it('shows hidden direction characters, and leaves other names alone', () => {
    expect(showName(DISGUISED)).toBe('invoice\ufffdfdp.exe')
    expect(showName('a\u2066b\u2069c')).toBe('a\ufffdb\ufffdc')
    for (const name of [HEBREW, 'été.txt', '名前.txt']) expect(showName(name)).toBe(name)
  })

  it.each(Object.keys(LANGUAGES) as Language[])('keeps them apart in the messages in %s', (language) => {
    currentLanguage.value = language
    expect(t.value.deleted(DISGUISED)).toContain('\u2068invoice\ufffdfdp.exe\u2069')
    expect(t.value.deleted(HEBREW)).toContain(`\u2068${HEBREW}\u2069`)
    expect(t.value.deleted('a.txt')).not.toMatch(/[\u2068\u2069]/)
    expect(t.value.checkDownload([DISGUISED, 'a.txt'])).not.toContain('\u202e')
    expect(t.value.errors.refusedName(DISGUISED)).toContain('invoice\ufffdfdp.exe')
  })

  it('does not change a sentence inside a message, or the name of a new file', () => {
    const reason = t.value.errors.refusedName(DISGUISED)
    expect(t.value.cantSave('a.txt', reason)).toContain(reason)
    expect(t.value.extractedName(DISGUISED)).toContain(DISGUISED)
  })
})
