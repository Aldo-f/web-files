import { t } from '@/i18n'
import { explainError } from '@/lib/operations'
import { checkPdf, PdfError } from '@/lib/pdf'
import type { PdfKey } from '@/lib/pdfLock'
import { mayContain } from '@/lib/searchBytes'
import { useDialogs } from './useDialogs'

/** Loaded only for a PDF with a password, because of the size of the library. */
const loadLock = () => import('@/lib/pdfLock')

interface Lock {
  /** The name of the protected file. */
  name: string
  key: PdfKey
}

/** How the unlocked copies in memory were protected. */
const locks = new WeakMap<File, Lock>()
/** Whether a file that was made of a protected one has its password too. */
const outcomes = new WeakMap<File, boolean>()

/** Whether anyone needs a password for this file, or its author doesn't allow changes. */
export async function isProtected(file: Blob): Promise<boolean> {
  // The word is never encrypted itself, so most files don't have to be opened for this.
  if (!(await mayContain(file, '/Encrypt'))) return false
  try {
    await checkPdf(file)
    return false
  } catch (error) {
    return error instanceof PdfError && error.problem === 'password'
  }
}

/**
 * Gives a copy that can be changed, and asks for the password when that is needed. Null when
 * cancelled. With `toRemove` the password has to give the right to take away the protection too.
 */
export async function unlocked(file: File, toRemove = false): Promise<File | null> {
  if (!(await isProtected(file))) return file
  const { findLock, PdfLockError, unlockPdf } = await loadLock()
  const lock = await findLock(file)
  if (!lock) return file
  let copy: File | null = null
  const open = async (password: string) => {
    const made = await unlockPdf(file, password, toRemove)
    copy = made.file
    locks.set(copy, { name: file.name, key: made.key })
  }
  const check = async (password: string) => {
    if (!password) return t.value.enterPassword
    try {
      await open(password)
      return null
    } catch (error) {
      if (!(error instanceof PdfLockError)) return explainError(error)
      return error.problem === 'wrong' ? t.value.wrongPassword : t.value.pdfNotOwner
    }
  }
  if (!lock.asksToOpen && !(toRemove ? lock.hasLimits : lock.isRestricted)) await open('')
  else {
    await useDialogs().ask({
      title: t.value.hasPassword(file.name),
      body: lock.asksToOpen ? undefined : t.value.pdfRestricted,
      confirm: t.value.unlock,
      input: { label: t.value.password, type: 'password', checking: t.value.checkingPassword, check },
    })
  }
  return copy
}

/** The copy itself when it may lose its password. Otherwise it asks for the password of the author. */
export const unlockedToRemove = async (file: File, copy: File) => (locks.get(copy)?.key.mayRemove ? copy : unlocked(file, true))

/** A file that gets something from a protected one is asked about in the same way. */
export function inheritLock(file: File, from: File) {
  const lock = locks.get(from)
  if (lock && !locks.has(file)) locks.set(file, lock)
}

export type Protect = (file: File) => Promise<File>

/**
 * Asks whether what is made of an unlocked copy gets the password of the original. Returns what
 * to do with the new file, or null when cancelled.
 */
export async function choosePdfPassword(source: File): Promise<Protect | null> {
  const lock = locks.get(source)
  if (!lock) return async (file) => file
  const { name, key } = lock
  const again: Protect = async (file) => {
    const made = await (await loadLock()).protectAgain(file, key)
    if (key.lock.asksToOpen) outcomes.set(made, true)
    return made
  }
  // Without a password there is nothing to choose, and only the owner may take away the limits.
  if (!key.password || !key.mayRemove) return again
  const answer = await useDialogs().ask({
    title: t.value.keepPasswordTitle(name),
    body: key.lock.asksToOpen ? t.value.pdfWithoutPassword : t.value.pdfWithoutLimits,
    confirm: t.value.keepPassword,
    alternative: { label: t.value.saveWithoutPassword, value: 'without' },
    prefersConfirm: true,
  })
  if (answer === null) return null
  return answer === 'without' ? async (file) => markUnprotected(file) : again
}

function markUnprotected(file: File) {
  outcomes.set(file, false)
  return file
}

/** Pictures can't have a password. Asks whether to go on, when the PDF has one. */
export async function maySaveAsPictures(source: File): Promise<boolean> {
  if (!locks.get(source)?.key.lock.asksToOpen) return true
  const answer = await useDialogs().ask({
    title: t.value.picturesWithoutPassword,
    body: t.value.picturesWithoutPasswordBody,
    confirm: t.value.saveWithoutPassword,
  })
  return answer !== null
}

/** What to say after saving. Empty when the original had no password. */
export function passwordOutcome(file: File): string {
  const hasPassword = outcomes.get(file)
  if (hasPassword === undefined) return ''
  return hasPassword ? t.value.pdfHasPassword : t.value.pdfNoPassword
}

/** Its contents were protected, so they may not be kept in a backup without a password. */
export const lostPassword = (file: File) => outcomes.get(file) === false

/** Returns null when cancelled. */
export async function askNewPassword(): Promise<Protect | null> {
  const password = await useDialogs().ask({
    title: t.value.protectWithPassword,
    body: t.value.pdfPasswordHelp,
    confirm: t.value.protect,
    input: { label: t.value.password, type: 'password', check: (value) => (value ? null : t.value.enterPassword) },
  })
  if (password === null) return null
  return async (file) => {
    const made = await (await loadLock()).protectPdf(file, password)
    outcomes.set(made, true)
    return made
  }
}

export const withoutPassword: Protect = async (file) => markUnprotected(file)
