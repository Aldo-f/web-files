/** This close to the edge, or past it, the view scrolls along. */
const EDGE = 12
/** In pixels for each frame. Further past the edge is faster. */
const FASTEST = 16

function speed(at: number, start: number, end: number) {
  if (at < start + EDGE) return -Math.min(FASTEST, (start + EDGE - at) / 3)
  if (at > end - EDGE) return Math.min(FASTEST, (at - end + EDGE) / 3)
  return 0
}

/** The part of the view that is on the screen. It can be cut off by the parts of the page around it. */
function visiblePart(view: Element) {
  let { left, top, right, bottom } = view.getBoundingClientRect()
  const cut = (box: { left: number; top: number; right: number; bottom: number }) => {
    ;[left, top] = [Math.max(left, box.left), Math.max(top, box.top)]
    ;[right, bottom] = [Math.min(right, box.right), Math.min(bottom, box.bottom)]
  }
  for (let around = view.parentElement; around; around = around.parentElement) {
    if (getComputedStyle(around).overflowY !== 'visible') cut(around.getBoundingClientRect())
  }
  cut({ left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight })
  return { left, top, right, bottom }
}

/** Scrolls `view` while something is dragged to its edge, also while the pointer stays there. */
export function edgeScroll(view: Element | null | undefined, onScroll: () => void) {
  let pointer: { clientX: number; clientY: number } | null = null
  let frame = 0

  function scroll() {
    frame = 0
    if (!view || !pointer) return
    const { left, top, right, bottom } = visiblePart(view)
    const { scrollLeft, scrollTop } = view
    view.scrollLeft += speed(pointer.clientX, left, right)
    view.scrollTop += speed(pointer.clientY, top, bottom)
    // At the end there is nothing left to scroll.
    if (view.scrollLeft === scrollLeft && view.scrollTop === scrollTop) return
    onScroll()
    frame = requestAnimationFrame(scroll)
  }

  return {
    move(event: PointerEvent) {
      pointer = event
      if (!frame) frame = requestAnimationFrame(scroll)
    },
    stop() {
      cancelAnimationFrame(frame)
      pointer = null
    },
  }
}
