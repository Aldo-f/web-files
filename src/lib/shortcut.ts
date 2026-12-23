type Keys = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey'>

/**
 * Whether this is Ctrl or Cmd with a letter. Keyboards for other scripts have no Latin letters, so
 * there the place of the key counts. On azerty and qwertz only the printed letter is right.
 */
export function isShortcut({ key, code, ctrlKey, metaKey, altKey }: Keys, letter: string): boolean {
  if (altKey || !(ctrlKey || metaKey)) return false
  if (/^\p{Script=Latin}$/u.test(key)) return key.toLowerCase() === letter
  // Not for a name of a key, such as "Process" or "Delete".
  return /^[\p{L}\p{M}]$/u.test(key) && code === `Key${letter.toUpperCase()}`
}
