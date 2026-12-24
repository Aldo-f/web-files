import { onBeforeUnmount } from 'vue'

const HOLD = 500
/** In pixels. A finger never stays completely still. */
const SLACK = 10

/**
 * Calls `act` when a finger is lifted after a long press. Not earlier, because what opens under
 * the finger would then get the tap. Not every browser gives a `contextmenu` event for this.
 */
export function useLongPress(act: (target: HTMLElement, x: number, y: number) => void) {
  let press: { x: number; y: number; isLong: boolean; timer: ReturnType<typeof setTimeout> } | null = null

  function stop() {
    clearTimeout(press?.timer)
    press = null
  }

  function start({ touches }: TouchEvent) {
    stop()
    const [touch] = touches
    if (!touch || touches.length > 1) return
    const started = { x: touch.clientX, y: touch.clientY, isLong: false, timer: setTimeout(() => (started.isLong = true), HOLD) }
    press = started
  }

  function move({ touches: [touch] }: TouchEvent) {
    if (press && touch && Math.hypot(touch.clientX - press.x, touch.clientY - press.y) > SLACK) stop()
  }

  function end(event: TouchEvent) {
    const done = press
    stop()
    if (!done?.isLong) return
    // Otherwise the browser also gives a click, which opens the file.
    event.preventDefault()
    act(event.target as HTMLElement, done.x, done.y)
  }

  onBeforeUnmount(stop)
  return { start, move, end, stop, isPressing: () => !!press }
}
