/** What a browser says about the sound that some of them can play, such as Safari and Edge. */
const PLAYABLE_WHEN: [codec: RegExp, type: string][] = [
  [/^A_AC3/, 'audio/mp4; codecs="ac-3"'],
  [/^A_EAC3/, 'audio/mp4; codecs="ec-3"'],
  [/^A_DTS/, 'audio/mp4; codecs="dtsc"'],
  [/^A_TRUEHD/, 'audio/mp4; codecs="mlpa"'],
]
/** The list of tracks is near the start. */
const HEAD = 256 * 1024
/** Before the name of a codec in a track. After it comes the length, in one byte that starts with a 1. */
const CODEC_FIELD = 0x86
const LENGTH_MARK = 0x80
const CODEC_NAME = /^A_[A-Z0-9_/]+$/

export function soundCodecs(head: Uint8Array): string[] {
  const names: string[] = []
  for (let at = head.indexOf(CODEC_FIELD); at >= 0; at = head.indexOf(CODEC_FIELD, at + 1)) {
    const length = (head[at + 1] ?? 0) - LENGTH_MARK
    if (length <= 0) continue
    const name = new TextDecoder().decode(head.subarray(at + 2, at + 2 + length))
    if (CODEC_NAME.test(name)) names.push(name)
  }
  return names
}

/** A browser plays such a video without sound, and gives no error. */
export async function lacksSound(file: Blob, canPlay = (type: string) => !!document.createElement('audio').canPlayType(type)) {
  const codecs = soundCodecs(new Uint8Array(await file.slice(0, HEAD).arrayBuffer()))
  const isPlayable = (codec: string) => {
    const [, type] = PLAYABLE_WHEN.find(([pattern]) => pattern.test(codec)) ?? []
    return !type || canPlay(type)
  }
  return codecs.length > 0 && !codecs.some(isPlayable)
}
