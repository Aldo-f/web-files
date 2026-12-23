import { nextTick } from 'vue'

export const canHaveFocus = (element: Element) =>
  element.isConnected && !element.matches(':disabled') && !element.closest('[inert]') && element.checkVisibility()

/** Browsers differ in when they take focus from something that is disabled or hidden. */
export const isFocusLost = () => {
  const { activeElement, body } = document
  return !activeElement || activeElement === body || !canHaveFocus(activeElement)
}

/** Focuses an element once the page is updated, unless something else has focus by then. */
export async function giveFocus(target: () => HTMLElement | null | undefined) {
  await nextTick()
  if (isFocusLost()) target()?.focus()
}

/** Which name takes the place of one that is gone: its new name, or else the next one. */
export function successor(before: string[], after: string[], gone: string): string | undefined {
  const place = before.indexOf(gone)
  if (place < 0) return
  const added = after.filter((name) => !before.includes(name))
  if (added.length === 1 && after.length === before.length) return added[0]
  const isLeft = (name: string) => after.includes(name)
  return before.slice(place).find(isLeft) ?? before.slice(0, place).findLast(isLeft)
}
