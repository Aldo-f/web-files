import { onBeforeUnmount, onMounted, watch, type Ref } from 'vue'
import { canHaveFocus, isFocusLost } from '@/lib/focus'

/**
 * Puts focus back after an action. `recover` chooses a new place when the element that had focus
 * is gone, and gets what was around that element.
 */
export function useFocus(
  busy: Ref<boolean>,
  changes: () => unknown[],
  recover: (surroundings: EventTarget[]) => void,
) {
  let last: HTMLElement | null = null
  let surroundings: EventTarget[] = []
  let isHeld = false

  function remember(event: FocusEvent) {
    last = event.target as HTMLElement
    surroundings = event.composedPath()
  }

  // Right away, because the page is made inert during a job and then loses focus. Between a job
  // and the refresh after it this runs again, and focus is lost by then.
  watch(busy, (isBusy) => {
    if (isBusy && !isFocusLost()) isHeld = true
  }, { flush: 'sync' })

  watch(() => [busy.value, ...changes()], () => {
    if (busy.value) return
    const wasHeld = isHeld
    isHeld = false
    if (!last || !isFocusLost()) return
    if (!canHaveFocus(last)) recover(surroundings)
    // Otherwise the person clicked an empty part of the page.
    else if (wasHeld) last.focus()
  }, { flush: 'post' })

  onMounted(() => document.addEventListener('focusin', remember))
  onBeforeUnmount(() => document.removeEventListener('focusin', remember))
}
