import { type Ref, watch } from 'vue'
import { t } from '@/i18n'
import { hasFilters } from '@/lib/searchFilters'
import { progressText } from '@/lib/progressText'
import type { Entry } from '@/lib/folders'
import { useAnnouncement } from './useAnnouncement'
import { useFiles } from './useFiles'
import { useListOrder } from './useListOrder'

/** Keys that are held down or pressed quickly give one message. */
const AFTER_KEYS = 300
const AFTER_TYPING = 600
/** A shorter job only tells its result. */
const JOB_STARTS_AFTER = 1000
const JOB_REPEATS_AFTER = 10_000

/** Tells a screen reader what is selected, shown and opened, and that a long job is still busy. */
export function useListAnnouncements(search: Ref<string>, matches: () => Entry[] | null) {
  const { here, entries, selection, opened, job } = useFiles()
  const { filters } = useListOrder()
  const { announcement, announce } = useAnnouncement()

  watch([selection, entries], ([chosen, listed], [before, listedBefore]) => {
    // Files that are gone or changed have their own message.
    const isByHand = listed === listedBefore
    if (isByHand && (chosen.length || before.length)) announce(t.value.selectedCount(chosen.length), AFTER_KEYS)
  })

  watch([search, here, () => ({ ...filters.value })], ([text, folder, chosen], [, folderBefore]) => {
    const shown = matches()
    if (!text.trim() || !shown || folder !== folderBefore) return
    announce(
      shown.length ? t.value.filesShown(shown.length, entries.value.length)
        : hasFilters(chosen) ? t.value.noFilteredMatches(text) : t.value.noMatches(text),
      AFTER_TYPING,
    )
  }, { flush: 'post' })

  watch(opened, (file, before) => {
    // A saved or renamed file was open already.
    const isSwitch = !before || entries.value.some(({ name }) => name === before.name)
    if (file && file.name !== before?.name && isSwitch) announce(t.value.fileOpened(file.name))
  })

  let start: ReturnType<typeof setTimeout> | undefined
  let repeat: ReturnType<typeof setInterval> | undefined
  watch(() => job.value?.label, (label) => {
    clearTimeout(start)
    clearInterval(repeat)
    if (!label) return
    start = setTimeout(() => announce(label), JOB_STARTS_AFTER)
    repeat = setInterval(() => {
      const done = job.value && progressText(job.value.progress)
      announce(done ? `${label} ${done}` : label)
    }, JOB_REPEATS_AFTER)
  })

  return announcement
}
