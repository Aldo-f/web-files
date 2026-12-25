/** Only what this site uses. The types in the package are for its other files. */
declare module 'libheif-js/libheif-wasm/libheif-bundle.mjs' {
  interface Picture {
    get_width(): number
    get_height(): number
    is_primary(): boolean
    /** Fills in the pixels, and gives null when that fails. */
    display(target: ImageData, done: (result: ImageData | null) => void): void
    free(): void
  }
  interface Library {
    HeifDecoder: new () => { decode(bytes: Uint8Array): Picture[] }
  }
  export default function start(): Library
}
