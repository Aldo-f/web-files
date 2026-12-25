import { locale, t } from '@/i18n'
import type { JobState } from './jobProgress'
import { formatSize } from './names'

/** Such as "23 of 400, 1.2 GB of 3.4 GB". Without a total only what is done, and maybe nothing. */
export function progressText({ files, bytes, total }: JobState): string {
  const { doneOf, filesDone } = t.value
  const number = (count: number) => count.toLocaleString(locale.value)
  if (!total) return files ? filesDone(files) : ''
  const count = total.files > 1 ? doneOf(number(files), number(total.files)) : ''
  const size = total.bytes ? doneOf(formatSize(Math.min(bytes, total.bytes)), formatSize(total.bytes)) : ''
  return [count, size].filter(Boolean).join(', ')
}

const MINUTE = 60_000

export function timeLeft(left: number): string {
  const minutes = Math.round(left / MINUTE)
  if (left < MINUTE) return t.value.secondsLeft
  return minutes < 90 ? t.value.minutesLeft(minutes) : t.value.hoursLeft(Math.round(minutes / 60))
}
