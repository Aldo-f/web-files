import SevenZip from '7z-wasm'
import wasmUrl from '7z-wasm/7zz.wasm?url&inline'
import { unpack, type UnpackRequest, type UnpackResult } from './sevenZip'

/** The program is part of this script, because the page may not load anything else. */
function wasmBinary(): ArrayBuffer {
  const text = atob(wasmUrl.slice(wasmUrl.indexOf(',') + 1))
  return Uint8Array.from(text, (character) => character.charCodeAt(0)).buffer
}

const start = (print: (line: string) => void) =>
  SevenZip({
    wasmBinary: wasmBinary(),
    // Otherwise it derives an address from this script, which has none of its own.
    locateFile: (name) => name,
    print,
    printErr: print,
  })

self.onmessage = async ({ data }: MessageEvent<UnpackRequest>) => {
  const result = await unpack(data, start).catch(
    // The most likely reason for a crash is running out of memory.
    (error: unknown): UnpackResult => ({
      status: error instanceof RangeError || error instanceof WebAssembly.RuntimeError ? 'large' : 'damaged',
    }),
  )
  self.postMessage(result)
}
