import type { FileEntry } from './folders'

export type Algorithm = 'SHA-256' | 'SHA-1' | 'SHA-512' | 'MD5'

const BY_LENGTH: Record<number, Algorithm> = { 32: 'MD5', 40: 'SHA-1', 64: 'SHA-256', 128: 'SHA-512' }

/** Finds a checksum in pasted text, such as "sha256: ab12…  file.zip". */
export function parseChecksum(text: string): { algorithm: Algorithm; value: string } | null {
  for (const [value] of text.toLowerCase().matchAll(/\b[0-9a-f]{32,128}\b/g)) {
    const algorithm = BY_LENGTH[value.length]
    if (algorithm) return { algorithm, value }
  }
  return null
}

/** Reads the file in parts, so its size doesn't matter. */
export async function checksum(
  entry: FileEntry,
  algorithm: Algorithm,
  signal?: AbortSignal,
): Promise<string> {
  const { createMD5, createSHA1, createSHA256, createSHA512 } = await import('hash-wasm')
  const create = { MD5: createMD5, 'SHA-1': createSHA1, 'SHA-256': createSHA256, 'SHA-512': createSHA512 }
  const hash = await create[algorithm]()
  hash.init()
  const sink = new WritableStream<Uint8Array<ArrayBuffer>>({
    write(chunk) {
      hash.update(chunk)
    },
  })
  await entry.writeTo(sink, signal)
  return hash.digest()
}
