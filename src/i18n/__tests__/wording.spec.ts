import { mount } from '@vue/test-utils'
import { afterEach, expect, it } from 'vitest'
import { nextTick } from 'vue'
import RiskIcon from '@/components/RiskIcon.vue'
import { currentLanguage, LANGUAGES, t, type Language } from '@/i18n'

const languages = Object.keys(LANGUAGES) as Language[]

afterEach(() => (currentLanguage.value = 'en'))

it('clears the selection with a word that never means deleting', () => {
  for (const language of languages) {
    currentLanguage.value = language
    expect(t.value.clearSelection).not.toMatch(/wissen|verwijder|effacer|supprimer|löschen/i)
  }
})

it('names a running job in Dutch differently from the button that starts it', () => {
  currentLanguage.value = 'nl'
  const { deleting, copying, moving, extracting, creatingZip, creatingPdf, savingZip, renaming, addingFiles, creatingFolder } = t.value
  const buttons = Object.values(t.value)
  for (const job of [deleting, copying, moving, extracting, creatingZip, creatingPdf, savingZip, renaming, addingFiles, creatingFolder]) {
    expect(buttons.filter((text) => text === job), job).toHaveLength(1)
  }
})

it('puts a space before the colon in French only', async () => {
  const icon = mount(RiskIcon, { props: { risk: { level: 'danger', reason: 'program' } } })
  expect(icon.attributes('title')).toMatch(/^Dangerous: This/)
  currentLanguage.value = 'fr'
  await nextTick()
  expect(icon.attributes('title')).toMatch(/^Dangereux\u00a0: Il/)
})
