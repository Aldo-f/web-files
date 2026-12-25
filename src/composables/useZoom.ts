import { nextTick } from 'vue'

/** Keeps the middle of what is in view in the middle while `change` makes the contents larger or smaller. */
export async function keepMiddle(element: HTMLElement | null, change: () => void) {
  if (!element) return change()
  const middle = (start: number, seen: number, whole: number) => (start + seen / 2) / whole
  const across = middle(element.scrollLeft, element.clientWidth, element.scrollWidth)
  const along = middle(element.scrollTop, element.clientHeight, element.scrollHeight)
  change()
  await nextTick()
  element.scrollLeft = across * element.scrollWidth - element.clientWidth / 2
  element.scrollTop = along * element.scrollHeight - element.clientHeight / 2
}
