/** Only what this site uses. The types in the package need those of Node. */
declare module 'utif2' {
  type Tags = Record<`t${number}`, ArrayLike<number>>
  interface JpegOptions {
    forceRGB: boolean
    isSourcePDF: boolean
  }
  const UTIF: {
    /** Adds the size and the data to the tags. Throws all kinds of things for a damaged picture. */
    decodeImage(file: ArrayBuffer, tags: Tags): void
    /** Four bytes for each pixel. */
    toRGBA8(page: Tags & { width: number; height: number; data: Uint8Array }): Uint8Array<ArrayBuffer>
    JpegDecoder: { prototype: { getData(options: JpegOptions): Uint8ClampedArray } }
  }
  export default UTIF
}

/** Only passed on to the library above. */
declare module 'pako' {
  const pako: object
  export default pako
}
