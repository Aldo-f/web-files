import { describe, expect, it } from 'vitest'
import { TextHistory, type TextChange } from '../textHistory'

/** A text area with its history. */
function makeEditor(text: string) {
  const history = new TextHistory(text)
  let caret = text.length
  const apply = (change: TextChange | null) => {
    if (!change) return false
    text = text.slice(0, change.start) + change.text + text.slice(change.end)
    caret = change.caret
    return true
  }
  const edit = (start: number, end: number, value: string) => {
    text = text.slice(0, start) + value + text.slice(end)
    caret = start + value.length
    history.typed(text, caret)
  }
  return {
    get text() {
      return text
    },
    get caret() {
      return caret
    },
    move: (position: number) => (caret = position),
    type: (value: string) => [...value].forEach((letter) => edit(caret, caret, letter)),
    backspace: () => edit(caret - 1, caret, ''),
    paste: edit,
    replace: (value: string) => apply(history.replace(value, caret, caret)),
    undo: () => apply(history.undo()),
    redo: () => apply(history.redo()),
  }
}

describe('history of a text', () => {
  it('undoes and redoes a replaced text as one step', () => {
    const editor = makeEditor('A one\nB one')
    editor.replace('A two\nB two')
    editor.undo()
    expect(editor.text).toBe('A one\nB one')
    editor.redo()
    expect(editor.text).toBe('A two\nB two')
  })

  it('keeps what was typed before and after a replaced text apart', () => {
    const editor = makeEditor('one')
    editor.type('x')
    editor.replace('twox')
    editor.move(4)
    editor.type('y')
    editor.undo()
    expect(editor.text).toBe('twox')
    editor.undo()
    expect(editor.text).toBe('onex')
    editor.undo()
    expect(editor.text).toBe('one')
    expect(editor.undo()).toBe(false)
  })

  it('goes back a word at a time', () => {
    const editor = makeEditor('')
    editor.type('big cat\nend')
    const seen = []
    while (editor.undo()) seen.push(editor.text)
    expect(seen).toEqual(['big cat\n', 'big cat', 'big ', ''])
  })

  it('joins deleted characters', () => {
    const editor = makeEditor('hello')
    editor.backspace()
    editor.backspace()
    expect(editor.text).toBe('hel')
    editor.undo()
    expect(editor.text).toBe('hello')
    expect(editor.caret).toBe(5)
  })

  it('knows where a repeated character was typed', () => {
    const editor = makeEditor('aaaa')
    editor.move(1)
    editor.type('ab')
    editor.undo()
    expect(editor.text).toBe('aaaa')
    expect(editor.caret).toBe(1)
  })

  it('forgets undone steps after typing', () => {
    const editor = makeEditor('')
    editor.type('a')
    editor.undo()
    editor.type('b')
    expect(editor.redo()).toBe(false)
    expect(editor.text).toBe('b')
  })

  it('restores a pasted text over a selection', () => {
    const editor = makeEditor('one two three')
    editor.paste(4, 7, 'much\nlonger')
    editor.undo()
    expect(editor.text).toBe('one two three')
    editor.redo()
    expect(editor.text).toBe('one much\nlonger three')
  })
})
