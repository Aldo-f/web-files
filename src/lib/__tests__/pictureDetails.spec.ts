// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { cameraDetails, jpgPart, jpgWithDetails, pngPart, pngWithParts } from '../../../e2e/pictureFiles'
import { NoPictureError, readPictureDetails, removePictureDetails } from '../pictureDetails'

const FRAME = jpgPart(0xc0, Uint8Array.of(8, 0, 1, 0, 1, 1, 1, 0x11, 0))
const SCAN = Buffer.from([0xff, 0xda, 0, 4, 1, 2, 9, 0xff, 0, 7, 0xff, 0xd9])
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8]), FRAME, SCAN])

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]),
  pngPart('IHDR', Uint8Array.of(0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0)),
  pngPart('pHYs', new Uint8Array(9)),
  pngPart('IDAT', Uint8Array.of(1, 2, 3)),
  pngPart('IEND', new Uint8Array()),
])

function webp(...chunks: [string, Uint8Array][]) {
  const parts = chunks.map(([name, contents]) => {
    const chunk = Buffer.alloc(8 + contents.length + (contents.length % 2))
    chunk.write(name)
    chunk.writeUInt32LE(contents.length, 4)
    chunk.set(contents, 8)
    return chunk
  })
  const contents = Buffer.concat([Buffer.from('WEBP'), ...parts])
  const size = Buffer.alloc(4)
  size.writeUInt32LE(contents.length)
  return Buffer.concat([Buffer.from('RIFF'), size, contents])
}

const wordsOf = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1')
const HIDDEN = ['Phone', '2024', 'AUTHOR', 'CITY', 'COMMENT', 'SECOND', 'ns.adobe']

describe('reading what a picture tells', () => {
  it.each([true, false])('finds the place, date and camera, with the low byte first: %s', (little) => {
    const found = readPictureDetails(jpgWithDetails(JPG, cameraDetails(6, { little, east: !little })))!
    expect(found.hasLocation).toBe(true)
    expect(found.location!.latitude).toBeCloseTo(50.84673, 5)
    expect(found.location!.longitude).toBeCloseTo(little ? -4.3525 : 4.3525, 5)
    expect(found.camera).toBe('Phone X')
    expect(found.taken).toEqual(new Date(2024, 4, 6, 7, 8, 9))
  })

  it('finds a place that is only in a text', () => {
    const photo = Buffer.concat([JPG.subarray(0, 2), jpgPart(0xe1, '<exif:GPSLatitude>50,50N'), JPG.subarray(2)])
    expect(readPictureDetails(photo)).toEqual({ hasLocation: true, location: null, taken: null, camera: '' })
  })

  it('finds nothing in a clean picture, and still offers to clean damaged details', () => {
    expect(readPictureDetails(JPG)).toBeNull()
    expect(readPictureDetails(PNG)).toBeNull()
    expect(readPictureDetails(Buffer.from('GIF89a'))).toBeNull()
    expect(readPictureDetails(new Uint8Array())).toBeNull()
    const details = cameraDetails()
    for (let length = 0; length < details.length; length += 5) {
      const damaged = jpgWithDetails(JPG, details.subarray(0, length))
      expect(readPictureDetails(damaged)).not.toBeNull()
      expect(Buffer.from(removePictureDetails(damaged))).toEqual(JPG)
    }
  })
})

describe('removing the details of a picture', () => {
  const EXIF = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0]

  it.each([1, 2, 3, 6, 8])('keeps only how a JPG has to be held: %i', (orientation) => {
    const clean = removePictureDetails(jpgWithDetails(JPG, cameraDetails(orientation)))
    for (const word of HIDDEN) expect(wordsOf(clean)).not.toContain(word)
    const turned = jpgPart(0xe1, 'Exif\0\0', Uint8Array.of(...EXIF, orientation, 0, 0, 0, 0, 0, 0))
    const wanted = [JPG.subarray(0, 2), ...(orientation === 1 ? [] : [turned]), JPG.subarray(2)]
    expect(Buffer.from(clean)).toEqual(Buffer.concat(wanted))
    expect(readPictureDetails(clean)).toBeNull()
  })

  it('removes the small copy of the picture in the first part of a JPG', () => {
    const head = (...copy: number[]) => jpgPart(0xe0, 'JFIF\0', Uint8Array.of(1, 1, 0, 0, 1, 0, 1, ...copy))
    const photo = (first: Buffer) => Buffer.concat([JPG.subarray(0, 2), first, JPG.subarray(2)])
    expect(Buffer.from(removePictureDetails(photo(head(1, 1, 7, 7, 7))))).toEqual(photo(head(0, 0)))
  })

  it.each([1, 6])('cleans a PNG and keeps the orientation %i', (orientation) => {
    const photo = Buffer.concat([
      pngWithParts(PNG, pngPart('eXIf', cameraDetails(orientation)), pngPart('tEXt', Buffer.from('Author\0AUTHOR')), pngPart('prVt', Buffer.from('CITY'))),
      Buffer.from('SECOND'),
    ])
    expect(readPictureDetails(photo)).toMatchObject({ hasLocation: true, camera: 'Phone X' })
    const clean = Buffer.from(removePictureDetails(photo))
    const turned = pngPart('eXIf', Uint8Array.of(...EXIF, orientation, 0, 0, 0, 0, 0, 0))
    expect(clean).toEqual(orientation === 1 ? PNG : pngWithParts(PNG, turned))
    expect(readPictureDetails(clean)).toBeNull()
  })

  it.each([1, 6])('cleans a WebP and keeps the orientation %i', (orientation) => {
    const head = (flags: number) => Uint8Array.of(flags, 0, 0, 0, 0, 0, 0, 0, 0, 0)
    const picture: [string, Uint8Array] = ['VP8L', Uint8Array.of(1, 2, 3)]
    const photo = webp(
      ['VP8X', head(0x1c)], picture, ['EXIF', cameraDetails(orientation)], ['XMP ', Buffer.from('AUTHOR')], ['ABCD', Buffer.from('CITY')],
    )
    expect(readPictureDetails(photo)).toMatchObject({ hasLocation: true, camera: 'Phone X' })
    const clean = Buffer.from(removePictureDetails(photo))
    const turned: [string, Uint8Array] = ['EXIF', Uint8Array.of(...EXIF, orientation, 0, 0, 0, 0, 0, 0)]
    expect(clean).toEqual(orientation === 1 ? webp(['VP8X', head(0x10)], picture) : webp(['VP8X', head(0x18)], picture, turned))
    expect(readPictureDetails(clean)).toBeNull()
  })

  it('refuses other files', () => {
    for (const file of ['', 'GIF89a', 'plain text', 'RIFF1234WEBP']) {
      expect(() => removePictureDetails(Buffer.from(file))).toThrow(NoPictureError)
    }
    expect(() => removePictureDetails(PNG.subarray(0, 40))).toThrow(NoPictureError)
  })
})
