import type { FileEntry } from './folders'

/** Reads only the first bytes of a file. Inside a zip, only that part is unpacked. */
export async function readHead(entry: FileEntry, length: number): Promise<Uint8Array> {
  const head = new Uint8Array(length)
  let filled = 0
  const sink = new WritableStream<Uint8Array<ArrayBuffer>>({
    write(chunk) {
      const part = chunk.subarray(0, length - filled)
      head.set(part, filled)
      filled += part.length
      // Failing here is how the source is told to stop.
      if (filled === length) throw new Error('Enough')
    },
  })
  try {
    await entry.writeTo(sink)
  } catch (error) {
    if (filled < length) throw error
  }
  return head.subarray(0, filled)
}
