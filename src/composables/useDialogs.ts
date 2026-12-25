import { shallowRef } from 'vue'

export interface CheckOptions {
  /** Stops the check when the question is cancelled. */
  signal?: AbortSignal
  /** Gets a number from 0 to 1. */
  onProgress?(part: number): void
}

/** Changed by the dialog, and read after the answer. */
export interface ZipChoices {
  isProtected: boolean
  password: string
  /** With this password the zip still opens in Windows File Explorer, because it keeps its older encryption. */
  explorerPassword: string | null
  /** The most bytes in one zip, null without a limit, and 0 while that isn't known yet. */
  partSize: number | null
  /** To warn about the files that are larger than one zip may be. */
  loadSizes(): Promise<{ name: string; size: number }[]>
}

export interface Question {
  title: string
  body?: string
  list?: { name: string; text: string }[]
  /** How many items the list leaves out. */
  more?: number
  confirm: string
  cancel?: string
  /** Another way to go on. Its value becomes the answer. */
  alternative?: { label: string; value: string; danger?: boolean }
  danger?: boolean
  /** Focuses the confirm button, so Enter chooses it. Otherwise the focus is on cancel. */
  prefersConfirm?: boolean
  input?: {
    label: string
    value?: string
    type?: 'text' | 'password'
    /** Returns what is wrong with the value, or null when it is fine. */
    check?(value: string, options?: CheckOptions): string | null | Promise<string | null>
    /** Something to know about a value that is fine, with another value to use instead. */
    note?(value: string): { text: string; label: string; value: string } | null
    /** Shown when the check takes a while. */
    checking?: string
  }
  /** Shows the options for a new zip. Has to be reactive. */
  zip?: ZipChoices
}

interface OpenQuestion extends Question {
  answer(value: string | null): void
}

const question = shallowRef<OpenQuestion | null>(null)

let last: Promise<unknown> = Promise.resolve()

/**
 * Resolves to the typed value ('' without an input), or null when cancelled. Waits until the
 * open question is answered, so nobody loses what they are typing.
 */
function ask(options: Question): Promise<string | null> {
  const answer = question.value ? last.then(() => show(options)) : show(options)
  last = answer
  return answer
}

function show(options: Question): Promise<string | null> {
  return new Promise((resolve) => {
    question.value = {
      ...options,
      answer: (value) => {
        question.value = null
        resolve(value)
      },
    }
  })
}

export const useDialogs = () => ({ question, ask })
