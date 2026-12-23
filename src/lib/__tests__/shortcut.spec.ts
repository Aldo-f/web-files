import { describe, expect, it } from 'vitest'
import { isShortcut } from '../shortcut'

const press = (key: string, code: string, extra = {}) =>
  ({ key, code, ctrlKey: true, metaKey: false, altKey: false, ...extra })

describe('isShortcut', () => {
  it('knows the printed letter, also with Caps Lock or Cmd', () => {
    expect(isShortcut(press('s', 'KeyS'), 's')).toBe(true)
    expect(isShortcut(press('S', 'KeyS'), 's')).toBe(true)
    expect(isShortcut(press('s', 'KeyS', { ctrlKey: false, metaKey: true }), 's')).toBe(true)
    expect(isShortcut(press('s', 'KeyS', { ctrlKey: false }), 's')).toBe(false)
  })

  it.each([
    ['Russian', 'ы', 'KeyS', 's'],
    ['Ukrainian', 'і', 'KeyS', 's'],
    ['Greek', 'σ', 'KeyS', 's'],
    ['Arabic', 'س', 'KeyS', 's'],
    ['Hebrew', 'כ', 'KeyF', 'f'],
    ['Korean', 'ㅁ', 'KeyA', 'a'],
    ['Hindi', 'ि', 'KeyF', 'f'],
  ])('uses the place of the key on a %s keyboard', (_, key, code, letter) => {
    expect(isShortcut(press(key, code), letter)).toBe(true)
    expect(isShortcut(press(key, 'KeyQ'), letter)).toBe(false)
  })

  it('uses the printed letter on azerty and dvorak', () => {
    expect(isShortcut(press('a', 'KeyQ'), 'a')).toBe(true)
    expect(isShortcut(press('q', 'KeyA'), 'a')).toBe(false)
    expect(isShortcut(press('o', 'KeyS'), 's')).toBe(false)
  })

  it('leaves AltGr letters and named keys alone', () => {
    expect(isShortcut(press('ś', 'KeyS', { altKey: true }), 's')).toBe(false)
    expect(isShortcut(press('ś', 'KeyS'), 's')).toBe(false)
    expect(isShortcut(press('Process', 'KeyS'), 's')).toBe(false)
  })
})
