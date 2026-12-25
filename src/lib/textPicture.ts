/** The same fonts as the preview of a stamp. The browser takes another one for letters that these don't have. */
const FONTS = 'Helvetica, Arial, sans-serif'
const DOTS_PER_POINT = 300 / 72
/** Some browsers can't make a wider picture. This is much wider than a page. */
const MAX_WIDTH = 8192

export interface TextPicture {
  /** A PNG as a data address. */
  image: string
  /** From the start of the line to the left side of the picture, in points. */
  left: number
  /** From the line that the letters stand on up to the top of the picture, in points. */
  up: number
  width: number
  height: number
}

/** Draws one line of text on a transparent picture. Returns null when nothing would be seen. */
export function pictureOfLine(text: string, size: number): TextPicture | null {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')!
  const measure = (scale: number) => {
    Object.assign(context, { font: `${size * scale}px ${FONTS}`, direction: 'ltr', textAlign: 'left' })
    const { actualBoundingBoxLeft, actualBoundingBoxRight, actualBoundingBoxAscent, actualBoundingBoxDescent } = context.measureText(text)
    // One pixel more, because the edges of letters are soft.
    const [left, up] = [Math.ceil(actualBoundingBoxLeft) + 1, Math.ceil(actualBoundingBoxAscent) + 1]
    return { scale, left, up, width: left + Math.ceil(actualBoundingBoxRight) + 1, height: up + Math.ceil(actualBoundingBoxDescent) + 1 }
  }
  let box = measure(DOTS_PER_POINT)
  if (box.width > MAX_WIDTH) box = measure((DOTS_PER_POINT * (MAX_WIDTH - 4)) / box.width)
  const { scale, left, up, width, height } = box
  if (width <= 2 || height <= 2) return null
  const { font } = context
  // A new size also forgets the font.
  Object.assign(canvas, { width, height })
  Object.assign(context, { font, direction: 'ltr', textAlign: 'left', fillStyle: '#000' })
  context.fillText(text, left, up)
  return { image: canvas.toDataURL('image/png'), left: -left / scale, up: up / scale, width: width / scale, height: height / scale }
}
