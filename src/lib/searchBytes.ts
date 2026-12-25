const PART = 4 * 1024 * 1024

/** Whether these letters without accents are in the file. Reads it in parts, because it can be large. */
export async function mayContain(file: Blob, word: string): Promise<boolean> {
  const decoder = new TextDecoder('latin1')
  // Every part starts a bit earlier, to find a word that is on a border.
  for (let start = 0; start < file.size; start += PART - word.length) {
    if (decoder.decode(await file.slice(start, start + PART).arrayBuffer()).includes(word)) return true
  }
  return false
}
