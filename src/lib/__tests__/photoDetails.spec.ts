import { describe, expect, it } from 'vitest'
import { copyDetails, turnPhoto } from '../photoDetails'

type Value = string | number[] | Field[]
/** Name, type and value. A list of fields is a group that is pointed to. */
type Field = [name: number, type: number, value: Value]

const SIZES: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 7: 1 }
const isGroup = (value: Value): value is Field[] => Array.isArray(value[0])

/** Writes details the way a camera does, with an optional small copy of the photo after the first list. */
function makeDetails(fields: Field[], little: boolean, thumbnail?: string): Uint8Array {
  const bytes = new Uint8Array(4000)
  const view = new DataView(bytes.buffer)
  let end = 8
  const write = (list: Field[]): number => {
    const start = end
    end += 2 + list.length * 12 + 4
    view.setUint16(start, list.length, little)
    list.forEach(([name, type, value], index) => {
      const at = start + 2 + index * 12
      view.setUint16(at, name, little)
      view.setUint16(at + 2, type, little)
      if (isGroup(value)) {
        view.setUint32(at + 4, 1, little)
        view.setUint32(at + 8, write(value), little)
        return
      }
      const values = typeof value === 'string' ? [...value].map((letter) => letter.charCodeAt(0)) : value
      const size = SIZES[type]!
      view.setUint32(at + 4, values.length, little)
      const place = values.length * size > 4 ? end : at + 8
      if (place === end) {
        view.setUint32(at + 8, end, little)
        end += values.length * size
      }
      values.forEach((item, position) => {
        if (size === 1) view.setUint8(place + position, item)
        else if (size === 2) view.setUint16(place + position * 2, item, little)
        else view.setUint32(place + position * 4, item, little)
      })
    })
    return start
  }
  view.setUint16(0, little ? 0x4949 : 0x4d4d)
  view.setUint16(2, 42, little)
  view.setUint32(4, 8, little)
  write(fields)
  if (thumbnail) {
    const next = write([[0x0201, 4, [end + 200]], [0x0202, 4, [thumbnail.length]]])
    view.setUint32(8 + 2 + fields.length * 12, next, little)
    end += 200
    bytes.set(new TextEncoder().encode(thumbnail), end)
    end += thumbnail.length
  }
  return bytes.slice(0, end)
}

const PICTURE = [0xff, 0xda, 0, 4, 1, 2, 9, 8, 7, 0xff, 0xd9]
const JFIF = [0xff, 0xe0, 0, 4, 1, 1]

function makeJpg(details?: Uint8Array): Uint8Array<ArrayBuffer> {
  const length = (details?.length ?? 0) + 8
  const part = details ? [0xff, 0xe1, length >> 8, length & 255, 0x45, 0x78, 0x69, 0x66, 0, 0, ...details] : []
  return new Uint8Array([0xff, 0xd8, ...JFIF, ...part, ...PICTURE])
}

/** Reads all fields again, apart from the code under test. */
function readFields(jpg: Uint8Array): Record<number, string | number> {
  const view = new DataView(jpg.buffer, jpg.byteOffset, jpg.length)
  const start = 2 + JFIF.length + 10
  expect(view.getUint16(start - 10)).toBe(0xffe1)
  const little = view.getUint16(start) === 0x4949
  const found: Record<number, string | number> = {}
  const read = (list: number) => {
    const count = view.getUint16(start + list, little)
    let previous = -1
    for (let index = 0; index < count; index++) {
      const at = start + list + 2 + index * 12
      const [name, type, length] = [view.getUint16(at, little), view.getUint16(at + 2, little), view.getUint32(at + 4, little)]
      expect(name).toBeGreaterThan(previous)
      previous = name
      const value = view.getUint32(at + 8, little)
      if ([0x8769, 0x8825, 0xa005].includes(name)) read(value)
      else if (type === 3) found[name] = view.getUint16(at + 8, little)
      else if (type === 4) found[name] = value
      else found[name] = String.fromCharCode(...jpg.subarray(length > 4 ? start + value : at + 8, (length > 4 ? start + value : at + 8) + length))
    }
  }
  read(view.getUint32(start + 4, little))
  return found
}

const CAMERA: Field[] = [
  [0x010f, 2, 'Phone maker\0'],
  [0x0112, 3, [6]],
  [0x8769, 4, [[0x9003, 2, '2024:05:06 07:08:09\0'], [0x927c, 7, 'small copy'], [0xa002, 4, [4000]]]],
  [0x8825, 4, [[1, 2, 'N\0'], [0x1d, 2, '2024:05:06\0']]],
]
const KEPT = { 0x010f: 'Phone maker\0', 0x9003: '2024:05:06 07:08:09\0', 1: 'N\0', 0x1d: '2024:05:06\0' }

describe.each([true, false])('details of a photo (little endian: %s)', (little) => {
  const photo = makeJpg(makeDetails(CAMERA, little, 'thumbnail'))

  it('stay when it is turned, and the picture is not written again', () => {
    const turned = turnPhoto(photo, 1)!
    expect(readFields(turned)).toEqual({ ...KEPT, 0x0112: 3, 0x927c: 'small copy', 0xa002: 4000 })
    expect(turned.filter((byte, index) => byte !== photo[index])).toEqual(new Uint8Array([3]))
    expect(turnPhoto(photo, 4)).toEqual(photo)
    expect(turnPhoto(photo, -1)).toEqual(turnPhoto(photo, 3))
  })

  it('get an orientation when they had none', () => {
    const plain = makeJpg(makeDetails(CAMERA.filter(([name]) => name !== 0x0112), little))
    expect(readFields(turnPhoto(plain, 1)!)).toEqual({ ...KEPT, 0x0112: 6, 0x927c: 'small copy', 0xa002: 4000 })
  })

  it('are copied to a cropped photo, without a small copy of the whole photo', () => {
    const cropped = copyDetails(photo, makeJpg())
    expect(readFields(cropped)).toEqual({ ...KEPT, 0x0112: 1 })
    expect(String.fromCharCode(...cropped)).not.toMatch(/thumbnail|small copy/)
    expect([...cropped.slice(-PICTURE.length)]).toEqual(PICTURE)
  })
})

it('turns a photo without details', () => {
  expect([1, 2, 3, 0].map((turns) => readFields(turnPhoto(makeJpg(), turns)!)[0x0112])).toEqual([6, 3, 8, 1])
})

it('turns a mirrored photo the right way', () => {
  const orientationAfter = (orientation: number) =>
    readFields(turnPhoto(makeJpg(makeDetails([[0x0112, 3, [orientation]]], true)), 1)!)[0x0112]
  expect([2, 7, 4, 5].map(orientationAfter)).toEqual([7, 4, 5, 2])
})

it('leaves other and damaged files alone', () => {
  const damaged = makeJpg(makeDetails([[0x8769, 4, [60_000]], [0x0112, 3, [1]]], true).slice(0, 30))
  expect(turnPhoto(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), 1)).toBeNull()
  expect(turnPhoto(new Uint8Array([0xff, 0xd8, 0xff]), 1)).toBeNull()
  const plain = makeJpg()
  expect(copyDetails(damaged, plain)).toBe(plain)
  expect(copyDetails(new Uint8Array(), plain)).toBe(plain)
})
