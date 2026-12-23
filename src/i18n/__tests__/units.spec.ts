import { afterEach, expect, it } from 'vitest'
import { currentLanguage, t } from '@/i18n'
import { formatSize } from '@/lib/names'

afterEach(() => (currentLanguage.value = 'en'))

it('uses the singular for zero and one in French', () => {
  currentLanguage.value = 'fr'
  expect([0, 1, 2].map(t.value.resultCount)).toEqual(['0 résultat', '1 résultat', '2 résultats'])
  expect([0, 1, 2].map(t.value.matchCount)).toEqual(['0 résultat', '1 résultat', '2 résultats'])
})

it('shows sizes in the units of the language', () => {
  const sizes = [5, 1536, 3 * 1024 ** 2, 20 * 1024 ** 3]
  expect(sizes.map(formatSize)).toEqual(['5 B', '1.5 KB', '3.0 MB', '20 GB'])
  currentLanguage.value = 'fr'
  expect(sizes.map(formatSize)).toEqual(['5 o', '1,5 Ko', '3,0 Mo', '20 Go'])
})

it.each([
  ['en', 'Delete'],
  ['nl', 'Delete'],
  ['fr', 'Suppr'],
  ['de', 'Entf'],
] as const)('names the Delete key in %s as on the keyboard', (language, key) => {
  currentLanguage.value = language
  expect(t.value.deleteKey).toBe(key)
})
