import { describe, expect, it } from 'vitest'
import { lacksSound } from '../matroska'

/** The part of a track with the name of its codec. */
const track = (codec: string) => `\xae\x90\x86${String.fromCharCode(0x80 + codec.length)}${codec}\xe1\x80`
const film = (...codecs: string[]) =>
  new Blob([Uint8Array.from(`\x1a\x45\xdf\xa3${codecs.map(track).join('')}`, (letter) => letter.charCodeAt(0))])

const never = () => false

describe('the sound of an .mkv', () => {
  it.each(['A_AC3', 'A_EAC3', 'A_DTS', 'A_DTS/MA', 'A_TRUEHD'])('is missing with %s', async (codec) => {
    expect(await lacksSound(film('V_MPEG4/ISO/AVC', codec), never)).toBe(true)
  })

  it('is not missing when one of the tracks can be played', async () => {
    for (const codecs of [['A_OPUS'], ['A_AAC'], ['A_AC3', 'A_AAC'], ['V_VP9'], []]) {
      expect(await lacksSound(film(...codecs), never), codecs.join()).toBe(false)
    }
  })

  it('is not missing in a browser that can play it', async () => {
    expect(await lacksSound(film('A_AC3'), (type) => type.includes('ac-3'))).toBe(false)
    expect(await lacksSound(film('A_DTS'), (type) => type.includes('ac-3'))).toBe(true)
  })

  it('does not depend on words elsewhere in the file', async () => {
    expect(await lacksSound(new Blob(['Encoded with A_AC3']), never)).toBe(false)
  })
})
