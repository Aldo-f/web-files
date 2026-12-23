import { t } from '@/i18n'
import { useDialogs } from './useDialogs'

/** Asks whether to save a PDF whose digital signature becomes invalid. */
export async function mayBreakSignature(): Promise<boolean> {
  const answer = await useDialogs().ask({
    title: t.value.signedTitle,
    body: t.value.signedBody,
    confirm: t.value.saveAnyway,
    danger: true,
  })
  return answer !== null
}
