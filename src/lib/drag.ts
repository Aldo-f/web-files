/** Touches that move less than this many pixels can also be a hand that rests on the screen. */
const REST = 10

export interface Drag {
  move(event: PointerEvent): void
  end?(): void
}

interface Waiting {
  /** Everything since the touch started, so nothing is lost when it turns out to be the drag. */
  events: PointerEvent[]
  begin(): Drag
}

/** Touches of which it is not clear yet whether they are a drag. */
const waiting = new Map<number, Waiting>()
let owner: { id: number; type: string; drag: Drag } | null = null

function endDrag() {
  const drag = owner?.drag
  owner = null
  drag?.end?.()
}

/** Starts the drag. Other fingers no longer count until they are lifted. */
function own({ events, begin }: Waiting) {
  endDrag()
  waiting.clear()
  const { pointerId: id, pointerType: type } = events[0]!
  owner = { id, type, drag: begin() }
  events.slice(1).forEach(owner.drag.move)
}

function onMove(event: PointerEvent) {
  if (owner?.id === event.pointerId) owner.drag.move(event)
  const touch = waiting.get(event.pointerId)
  if (!touch) return
  touch.events.push(event)
  const { clientX, clientY } = touch.events[0]!
  if (Math.hypot(event.clientX - clientX, event.clientY - clientY) > REST) own(touch)
}

function onEnd(event: PointerEvent) {
  const touch = waiting.get(event.pointerId)
  // A tap only counts when the finger is lifted, and when no other finger did something meanwhile.
  if (touch && event.type === 'pointerup') own(touch)
  waiting.delete(event.pointerId)
  if (owner?.id === event.pointerId) endDrag()
  if (!owner && !waiting.size) listen('removeEventListener')
}

/** On the window, because the dragged element can disappear before the finger is lifted. */
function listen(change: 'addEventListener' | 'removeEventListener') {
  window[change]('pointermove', onMove as EventListener)
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) window[change](name, onEnd as EventListener)
}

/**
 * Follows a drag with one pointer, from its `pointerdown`. A second finger or a resting hand
 * doesn't take part, also when it was there first. A pen always wins from fingers.
 */
export function followDrag(event: PointerEvent, begin: () => Drag) {
  if (event.button !== 0) return
  const { pointerId, pointerType } = event
  const penWins = pointerType === 'pen' && owner?.type === 'touch'
  if (owner && owner.id !== pointerId && !penWins) return
  ;(event.currentTarget as HTMLElement).setPointerCapture(pointerId)
  listen('addEventListener')
  const started = { events: [event], begin }
  if (pointerType === 'touch') waiting.set(pointerId, started)
  else own(started)
}
