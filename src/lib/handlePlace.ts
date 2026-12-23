/** Big enough to touch, also for the item that the handle belongs to. In pixels. */
export const TARGET = 24
const GAP = 3

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

export interface HandleSide {
  /** At the right side, so dragging to the right makes the item larger. */
  right: boolean
  below: boolean
  /** At a corner, or only above, below or beside the item. */
  from: 'corner' | 'vertical' | 'horizontal'
}

const SIDES: HandleSide[] = (['corner', 'vertical', 'horizontal'] as const).flatMap((from) =>
  [true, false].flatMap((below) => [true, false].map((right) => ({ right, below, from }))),
)

const clamp = (value: number, high: number) => Math.min(Math.max(value, 0), Math.max(0, high))

/** The place around an item that also moves it. Very small items get some room around them. */
function grabArea({ x, y, width, height }: Box): Box {
  const [more, higher] = [Math.max(0, TARGET - width), Math.max(0, TARGET - height)]
  return { x: x - more / 2, y: y - higher / 2, width: width + more, height: height + higher }
}

function outside(item: Box, { right, below, from }: HandleSide, page: { width: number; height: number }) {
  const { x, y, width, height } = grabArea(item)
  const beside = right ? x + width + GAP : x - TARGET - GAP
  const under = below ? y + height + GAP : y - TARGET - GAP
  const along = clamp(right ? x + width - TARGET : x, page.width - TARGET)
  const down = clamp(below ? y + height - TARGET : y, page.height - TARGET)
  return { x: from === 'vertical' ? along : beside, y: from === 'horizontal' ? down : under }
}

/** Where the handle goes on this side. Stays on the page, because the page cuts off the rest. */
export function handlePlace(item: Box, side: HandleSide, page: { width: number; height: number }) {
  const { x, y } = outside(item, side, page)
  return { x: clamp(x, page.width - TARGET), y: clamp(y, page.height - TARGET) }
}

/** The first side where the handle is on the page without covering the item. */
export function handleSide(item: Box, page: { width: number; height: number }): HandleSide {
  const fits = (side: HandleSide) => {
    const [wanted, place] = [outside(item, side, page), handlePlace(item, side, page)]
    return wanted.x === place.x && wanted.y === place.y
  }
  return SIDES.find(fits) ?? SIDES[0]!
}
