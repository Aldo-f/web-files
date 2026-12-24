import { onScopeDispose, ref } from 'vue'

/** Long enough for a screen reader to notice that the text was gone, so it reads the same text again. */
const GAP = 100

/** The text for a hidden `role="status"`, which has to be on the page before the first message. */
export function useAnnouncement() {
  const announcement = ref('')
  let timer: ReturnType<typeof setTimeout> | undefined

  /** Only the last message is read when more come within the delay. */
  function announce(text: string, delay = GAP) {
    clearTimeout(timer)
    announcement.value = ''
    timer = setTimeout(() => (announcement.value = text), delay)
  }

  onScopeDispose(() => clearTimeout(timer))
  return { announcement, announce }
}
