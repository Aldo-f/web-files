import { nameInText } from '@/lib/showName'
import type { Messages } from './en'

/** Makes the name of a new file, so it needs the exact name. */
const EXACT = new Set(['extractedName'])
/** The place of an argument that is a sentence, in which the names are safe already. */
const SENTENCES: Record<string, number> = { cantShow: 0, cantAddFolder: 0, originalStays: 0, cantOpen: 1, cantSave: 1 }

type Texts = Record<string, unknown>
type Message = (...values: unknown[]) => string

const safe = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(safe)
  return typeof value === 'string' ? nameInText(value) : value
}

function protect(texts: Texts): Texts {
  const entries = Object.entries(texts).map(([key, text]) => {
    if (typeof text === 'function' && !EXACT.has(key)) {
      const message = text as Message
      const protectedMessage: Message = (...values) =>
        message(...values.map((value, index) => (SENTENCES[key] === index ? value : safe(value))))
      return [key, protectedMessage]
    }
    const isGroup = typeof text === 'object' && text !== null && !Array.isArray(text)
    return [key, isGroup ? protect(text as Texts) : text]
  })
  return Object.fromEntries(entries) as Texts
}

/** Names of files can hold hidden characters that turn the rest of a message around. */
export const withSafeNames = (messages: Messages) => protect(messages) as Messages
