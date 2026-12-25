import { crc32 } from 'node:zlib'

const words = (little: boolean, ...values: number[]) => {
  const bytes = Buffer.alloc(values.length * 4)
  values.forEach((value, index) => (little ? bytes.writeUInt32LE(value, index * 4) : bytes.writeUInt32BE(value, index * 4)))
  return bytes
}

/** Camera details: a phone in Brussels, on 6 May 2024, at 50.84673 north and 4.35250 west or east. */
export function cameraDetails(orientation = 1, { little = false, east = true } = {}): Buffer {
  const short = (value: number) => (little ? [value & 255, value >> 8] : [value >> 8, value & 255])
  const field = (name: number, type: number, count: number, value: Buffer) =>
    Buffer.concat([Buffer.from([...short(name), ...short(type)]), words(little, count), value])
  const list = (...fields: Buffer[]) => Buffer.concat([Buffer.from(short(fields.length)), ...fields, Buffer.alloc(4)])
  const small = (...bytes: number[]) => Buffer.from([...bytes, 0, 0, 0, 0].slice(0, 4))
  const model = Buffer.from('Phone X\0')
  const date = Buffer.from('2024:05:06 07:08:09\0')
  // 8 for the head, then a list of 4 fields, 1 field and 4 fields.
  const [settings, place, values] = [8 + 54, 8 + 54 + 18, 8 + 54 + 18 + 54]
  const [latitude, longitude] = [values + model.length + date.length, values + model.length + date.length + 24]
  return Buffer.concat([
    Buffer.from(little ? 'II' : 'MM'), Buffer.from(short(42)), words(little, 8),
    list(
      field(0x0110, 2, model.length, words(little, values)),
      field(0x0112, 3, 1, small(...short(orientation))),
      field(0x8769, 4, 1, words(little, settings)),
      field(0x8825, 4, 1, words(little, place)),
    ),
    list(field(0x9003, 2, date.length, words(little, values + model.length))),
    list(
      field(1, 2, 2, small(0x4e)),
      field(2, 5, 3, words(little, latitude)),
      field(3, 2, 2, small(east ? 0x45 : 0x57)),
      field(4, 5, 3, words(little, longitude)),
    ),
    model, date,
    words(little, 50, 1, 50, 1, 4823, 100), words(little, 4, 1, 21, 1, 900, 100),
  ])
}

export function jpgPart(marker: number, ...contents: (string | Uint8Array)[]): Buffer {
  const bytes = Buffer.concat(contents.map((part) => (typeof part === 'string' ? Buffer.from(part, 'latin1') : part)))
  return Buffer.concat([Buffer.from([0xff, marker, (bytes.length + 2) >> 8, (bytes.length + 2) & 255]), bytes])
}

/** Puts details in a JPG, and a second photo after it, as phones do. */
export const jpgWithDetails = (photo: Uint8Array, details: Uint8Array): Buffer =>
  Buffer.concat([
    photo.subarray(0, 2), jpgPart(0xe1, 'Exif\0\0', details), jpgPart(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x>AUTHOR</x>'),
    jpgPart(0xed, 'Photoshop 3.0\0CITY'), jpgPart(0xfe, 'COMMENT'), photo.subarray(2), Buffer.from('SECOND PHOTO'),
  ])

export function pngPart(name: string, contents: Uint8Array): Buffer {
  const named = Buffer.concat([Buffer.from(name), contents])
  return Buffer.concat([words(false, contents.length), named, words(false, crc32(named))])
}

/** Puts parts after the first one, which holds the size of the picture. */
export const pngWithParts = (photo: Uint8Array, ...parts: Buffer[]): Buffer =>
  Buffer.concat([photo.subarray(0, 33), ...parts, photo.subarray(33)])
