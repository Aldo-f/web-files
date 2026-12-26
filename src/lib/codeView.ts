import { history, insertNewline, isolateHistory, redo, standardKeymap, undo } from '@codemirror/commands'
import { Compartment, EditorSelection, EditorState } from '@codemirror/state'
import { EditorView, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view'
import { isShortcut } from './shortcut'

export interface ViewOptions {
  text: string
  label(): string
  readOnly: boolean
  wraps: boolean
  onChange(): void
  /** Returns true when the key is used. */
  onKey(event: KeyboardEvent): boolean
  onPointer(): void
}

const FONT = "0.875rem/1.5 'Cascadia Mono', Consolas, ui-monospace, monospace"

const theme = EditorView.theme({
  '&': { height: '100%', color: 'var(--text)', backgroundColor: 'var(--surface)' },
  '&.cm-focused': { outline: '2px solid var(--accent)', outlineOffset: '-2px' },
  '.cm-scroller': { font: FONT, lineHeight: '1.5' },
  '.cm-content': { padding: '0.75rem 0', caretColor: 'var(--text)' },
  '.cm-line': { padding: '0 1rem 0 0.75rem' },
  '.cm-gutters': { color: 'var(--muted)', backgroundColor: 'var(--surface)', borderInlineEnd: '1px solid var(--line)' },
  '.cm-activeLineGutter': { color: 'var(--text)', backgroundColor: 'transparent' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 0.5rem 0 0.75rem' },
})

const hasFiles = (event: DragEvent) => !!event.dataTransfer?.types.includes('Files')

/**
 * The text editor. It is in a shadow root, because the security policy of the page refuses the
 * styles that CodeMirror adds to a document.
 */
export class CodeView {
  private readonly view: EditorView
  private readonly readOnly = new Compartment()
  private readonly wrapping = new Compartment()

  constructor(host: HTMLElement, private readonly options: ViewOptions) {
    const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
    this.view = new EditorView({
      root,
      parent: root,
      state: EditorState.create({ doc: options.text, extensions: this.extensions() }),
    })
  }

  private extensions() {
    const { label, readOnly, wraps, onChange, onKey, onPointer } = this.options
    return [
      theme,
      lineNumbers(),
      highlightActiveLineGutter(),
      history(),
      EditorView.perLineTextDirection.of(true),
      this.readOnly.of(this.readOnlyState(readOnly)),
      this.wrapping.of(wraps ? EditorView.lineWrapping : []),
      EditorView.contentAttributes.of(() => ({
        'aria-label': label(),
        // It has focus without this too, but not every checker knows.
        tabindex: '0',
        translate: 'no',
        spellcheck: 'false',
        autocorrect: 'off',
        autocapitalize: 'off',
        writingsuggestions: 'false',
      })),
      EditorView.updateListener.of(({ docChanged }) => {
        if (docChanged) onChange()
      }),
      EditorView.domEventHandlers({
        keydown: (event) => onKey(event) || this.undoWithKeys(event),
        pointerdown: () => onPointer(),
        // Files that are dropped are added to the list by the app. The editor would type their contents.
        drop: hasFiles,
      }),
      // Without indenting, which would change what someone types. Tab goes to the next button.
      keymap.of([{ key: 'Enter', run: insertNewline, shift: insertNewline }, ...standardKeymap]),
    ]
  }

  private readOnlyState(is: boolean) {
    // It keeps its cursor, so the text can be read and selected with the keyboard.
    return [EditorState.readOnly.of(is), is ? EditorView.contentAttributes.of({ 'aria-readonly': 'true', inputmode: 'none' }) : []]
  }

  /** Also on keyboards without Latin letters. */
  private undoWithKeys(event: KeyboardEvent): boolean {
    const isUndo = isShortcut(event, 'z')
    if (event.isComposing || !(isUndo || isShortcut(event, 'y'))) return false
    if (isUndo && !event.shiftKey) undo(this.view)
    else redo(this.view)
    // Also when there is nothing to undo, or else the app would undo something with files.
    return true
  }

  get text(): string {
    return this.view.state.doc.toString()
  }

  get lines(): number {
    return this.view.state.doc.lines
  }

  get selection(): { from: number; to: number } {
    const { from, to } = this.view.state.selection.main
    return { from, to }
  }

  focus() {
    this.view.focus()
  }

  select(from: number, to = from) {
    this.view.dispatch({
      selection: EditorSelection.range(from, to),
      effects: EditorView.scrollIntoView(from, { y: 'center' }),
    })
    this.focus()
  }

  goToLine(number: number) {
    this.select(this.view.state.doc.line(Math.min(Math.max(number, 1), this.lines)).from)
  }

  /** One step for undo. */
  replace(from: number, to: number, insert: string, caret: number) {
    this.view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: caret },
      annotations: isolateHistory.of('full'),
      effects: EditorView.scrollIntoView(caret, { y: 'nearest' }),
    })
    this.focus()
  }

  setReadOnly(is: boolean) {
    this.view.dispatch({ effects: this.readOnly.reconfigure(this.readOnlyState(is)) })
  }

  setWraps(is: boolean) {
    this.view.dispatch({ effects: this.wrapping.reconfigure(is ? EditorView.lineWrapping : []) })
  }

  /** After another language or name. */
  updateLabel() {
    this.view.dispatch({})
  }

  destroy() {
    this.view.destroy()
  }
}
