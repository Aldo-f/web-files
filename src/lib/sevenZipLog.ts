/**
 * Whether 7-Zip says that the password is missing or wrong. Its messages also hold the names
 * of the archive and of the files inside, which can contain the word "password" themselves.
 */
export function blamesPassword(log: string, archive: string): boolean {
  const messages = log.replaceAll(archive, '')
  return /^(?:Open )?(?:ERROR:[ :]*(?:[^:\n]*\. )?|Cannot open encrypted archive\. )Wrong password/m.test(messages)
}

export interface ItemError {
  reason: string
  /** Often the name of the file, sometimes after more details. */
  about: string
}

/** What went wrong with single files while unpacking. Null when the archive itself can't be read. */
export function itemErrors(log: string): ItemError[] | null {
  const errors = [...log.matchAll(/^ERROR: (.*?)(?: : (.*))?$/gm)].map(([, reason = '', about = '']) => ({
    reason,
    about,
  }))
  // A strange name can look like a message, and then the numbers differ.
  const total = [...log.matchAll(/^Sub items Errors: (\d+)$/gm)].at(-1)?.[1]
  const isAboutItems = !/^(?:Open Errors: |Can't open as archive: |Open ERROR: )/m.test(log)
  return isAboutItems && Number(total) === errors.length ? errors : null
}

export interface ListedItem {
  path: string
  size: number
  isSymbolicLink: boolean
  /** The other file of which this is a hard link or a copy without contents of its own. */
  sameAs: string
}

/** Reads the items in a listing made with `-slt`. */
export function listedItems(log: string): ListedItem[] {
  const details = log.split('\n----------\n')[1] ?? ''
  return details.split(/\n\n(?=Path = |Size = )/).map((block) => {
    const value = (key: string) => new RegExp(`^${key} = (.*)$`, 'm').exec(block)?.[1] ?? ''
    return {
      path: value('Path'),
      size: Number(value('Size')),
      // A .7z only shows it in the attributes.
      isSymbolicLink: !!value('Symbolic Link') || /^(?:Attributes|Mode) = (?:.* )?l[-\w]{9}$/m.test(block),
      sameAs: value('Hard Link') || value('Copy Link'),
    }
  })
}
