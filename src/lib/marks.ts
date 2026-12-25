import type { Point } from './crop'

/** Something that is drawn on a picture. Places and sizes are in pixels of the picture. */
export type Mark =
  | { kind: 'text'; words: string; at: Point; size: number }
  | { kind: 'arrow'; from: Point; to: Point; thickness: number }

/** Red shows on light pictures, and its white edge on dark ones. */
const COLOR = '#c4001a'
const EDGE = '#fff'

type Context = CanvasRenderingContext2D

const fontOf = (size: number) => `bold ${size}px system-ui, sans-serif`
const edgeOf = (size: number) => Math.max(2, size / 6)

function trace(context: Context, points: [x: number, y: number][]) {
  context.beginPath()
  points.forEach(([x, y], index) => (index ? context.lineTo(x, y) : context.moveTo(x, y)))
  context.closePath()
}

export function drawMark(context: Context, mark: Mark) {
  context.save()
  context.fillStyle = COLOR
  context.strokeStyle = EDGE
  // Without this, sharp corners of the edge stick out.
  context.lineJoin = 'round'
  if (mark.kind === 'text') {
    context.font = fontOf(mark.size)
    context.textBaseline = 'top'
    context.lineWidth = 2 * edgeOf(mark.size)
    context.strokeText(mark.words, mark.at.x, mark.at.y)
    context.fillText(mark.words, mark.at.x, mark.at.y)
  } else {
    const { from, to, thickness } = mark
    const length = Math.hypot(to.x - from.x, to.y - from.y)
    const point = Math.min(thickness * 4, length)
    const [half, wide, neck] = [thickness / 2, point / 2, length - point]
    context.translate(from.x, from.y)
    context.rotate(Math.atan2(to.y - from.y, to.x - from.x))
    trace(context, [[0, -half], [neck, -half], [neck, -wide], [length, 0], [neck, wide], [neck, half], [0, half]])
    context.lineWidth = Math.max(4, thickness)
    context.stroke()
    context.fill()
  }
  context.restore()
}

export function sizeOfText(context: Context, words: string, size: number) {
  context.save()
  context.font = fontOf(size)
  const { width } = context.measureText(words)
  context.restore()
  return { width: Math.ceil(width), height: Math.ceil(size * 1.2) }
}
