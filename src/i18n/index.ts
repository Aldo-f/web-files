import { computed, ref, watchEffect } from 'vue'
import { en, type Messages } from './en'
import { nl } from './nl'
import { fr } from './fr'
import { de } from './de'
import { withSafeNames } from './safeNames'

export const LANGUAGES = { en: 'English', nl: 'Nederlands', fr: 'Français', de: 'Deutsch' }
export type Language = keyof typeof LANGUAGES

const MESSAGES: Record<Language, Messages> = {
  en: withSafeNames(en),
  nl: withSafeNames(nl),
  fr: withSafeNames(fr),
  de: withSafeNames(de),
}
const STORAGE_KEY = 'web-files-language'

const isLanguage = (value: unknown): value is Language =>
  typeof value === 'string' && Object.hasOwn(LANGUAGES, value)

function savedLanguage(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY)
  } catch {
    // Private windows may block storage.
    return null
  }
}

/** The saved choice, else the first browser language that is available, else English. */
export function pickLanguage(saved: string | null, preferred: readonly string[]): Language {
  if (isLanguage(saved)) return saved
  return preferred.map((locale) => locale.split('-')[0]).find(isLanguage) ?? 'en'
}

const language = ref(pickLanguage(savedLanguage(), navigator.languages ?? []))

/** The texts in the current language. */
export const t = computed(() => MESSAGES[language.value])

/** The browser's own variant when there is one, such as nl-BE, for dates and numbers. */
export const locale = computed(
  () =>
    navigator.languages?.find((item) => item.split('-')[0] === language.value) ?? language.value,
)

export const currentLanguage = computed({
  get: () => language.value,
  set: (value) => {
    language.value = value
    try {
      localStorage.setItem(STORAGE_KEY, value)
    } catch {
      // The choice then only lasts until the page closes.
    }
  },
})

if (typeof document !== 'undefined') {
  watchEffect(() => (document.documentElement.lang = language.value))
}
