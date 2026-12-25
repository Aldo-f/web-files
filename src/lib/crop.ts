export interface Size {
  width: number
  height: number
}

/** Part of a picture, in whole pixels. */
export interface Area extends Size {
  left: number
  top: number
}

export interface Point {
  x: number
  y: number
}

/** The side or corner that is dragged: -1 is left or top, 1 is right or bottom, 0 stays where it is. */
export interface Grip {
  x: -1 | 0 | 1
  y: -1 | 0 | 1
}

/** Width divided by height, or null when the shape is free. */
export type Ratio = number | null

export const limit = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high))

/** The short side is rounded first, so the long side is never more than half a pixel off. */
function fromShort(wanted: number, ratio: number, maxShort: number, maxLong: number): [short: number, long: number] {
  // Rounding errors may not take away the last pixel.
  const most = Math.floor(Math.min(maxShort, maxLong * ratio) + 1e-6)
  const short = limit(Math.round(wanted), 1, Math.max(1, most))
  return [short, limit(Math.round(short / ratio), 1, Math.max(1, maxLong))]
}

/** The size with this shape that is closest to a width and fits. */
export function sizeWith(ratio: number, width: number, room: Size): Size {
  if (ratio <= 1) {
    const [short, long] = fromShort(width, ratio, room.width, room.height)
    return { width: short, height: long }
  }
  const [short, long] = fromShort(width / ratio, 1 / ratio, room.height, room.width)
  return { width: long, height: short }
}

/** The largest frame with this shape in the middle of another one. */
export function shapeInside(area: Area, ratio: Ratio): Area {
  if (ratio === null) return area
  const size = sizeWith(ratio, area.width, area)
  return {
    ...size,
    left: area.left + Math.floor((area.width - size.width) / 2),
    top: area.top + Math.floor((area.height - size.height) / 2),
  }
}

/** Keeps what was typed inside the picture and in the chosen shape. The other side follows the one that was typed. */
export function keepInside(area: Area, picture: Size, ratio: Ratio, typed: keyof Area = 'width'): Area {
  const left = limit(Math.round(area.left), 0, picture.width - 1)
  const top = limit(Math.round(area.top), 0, picture.height - 1)
  const room = { width: picture.width - left, height: picture.height - top }
  if (ratio !== null) return { left, top, ...sizeWith(ratio, typed === 'height' ? area.height * ratio : area.width, room) }
  return {
    left,
    top,
    width: limit(Math.round(area.width), 1, room.width),
    height: limit(Math.round(area.height), 1, room.height),
  }
}

export function moveArea(area: Area, by: Point, picture: Size): Area {
  return {
    ...area,
    left: limit(Math.round(area.left + by.x), 0, picture.width - area.width),
    top: limit(Math.round(area.top + by.y), 0, picture.height - area.height),
  }
}

/** One direction of a drag: the side that stays, how far the pointer is from it, and how far it can go. */
function stretchSide(start: number, length: number, grip: -1 | 0 | 1, target: number, total: number) {
  if (grip === 0) {
    const middle = start + length / 2
    return { distance: 0, room: total, place: (size: number) => limit(Math.round(middle - size / 2), 0, total - size) }
  }
  const fixed = grip === 1 ? start : start + length
  const isForward = target > fixed || (target === fixed && fixed < total)
  return {
    distance: Math.abs(target - fixed),
    room: isForward ? total - fixed : fixed,
    place: (size: number) => (isForward ? fixed : fixed - size),
  }
}

/** Drags a side or corner to a place. Past the other side, the frame turns over. */
export function stretchArea(area: Area, grip: Grip, target: Point, picture: Size, ratio: Ratio): Area {
  const x = stretchSide(area.left, area.width, grip.x, target.x, picture.width)
  const y = stretchSide(area.top, area.height, grip.y, target.y, picture.height)
  let size: Size
  if (ratio === null) {
    size = {
      width: grip.x === 0 ? area.width : limit(Math.round(x.distance), 1, x.room),
      height: grip.y === 0 ? area.height : limit(Math.round(y.distance), 1, y.room),
    }
  } else {
    size = sizeWith(ratio, Math.max(x.distance, y.distance * ratio), { width: x.room, height: y.room })
  }
  return { left: x.place(size.width), top: y.place(size.height), ...size }
}
