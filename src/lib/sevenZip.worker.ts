import SevenZip from '../../vendor/7-zip/7zz.js'
import wasmUrl from '../../vendor/7-zip/7zz.wasm?url&inline'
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

/** Always gives an answer, because the page waits for it. */
async function answer(request: UnpackRequest): Promise<UnpackResult> {
  // A strict browser policy can turn it off, and then it doesn't exist at all.
  if (typeof WebAssembly === 'undefined') return { status: 'unavailable' }
  try {
    return await unpack(request, start)
  } catch (error) {
    // The most likely reason for a crash is running out of memory.
    const isTooLarge = error instanceof RangeError || error instanceof WebAssembly.RuntimeError
    return { status: isTooLarge ? 'large' : 'damaged' }
  }
}

self.onmessage = async ({ data }: MessageEvent<UnpackRequest>) => self.postMessage(await answer(data))
