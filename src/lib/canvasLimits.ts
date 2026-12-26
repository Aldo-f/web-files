/** Every pixel takes 4 bytes, and more than one copy of the picture is needed. */
export const MAX_PIXELS = 120_000_000
/** What a browser can draw on. */
export const MAX_SIDE = 16_384

export const isTooLarge = (width: number, height: number) => width * height > MAX_PIXELS || Math.max(width, height) > MAX_SIDE
