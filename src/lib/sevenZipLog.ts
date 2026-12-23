/**
 * Whether 7-Zip says that the password is missing or wrong. Its messages also hold the names
 * of the archive and of the files inside, which can contain the word "password" themselves.
 */
export function blamesPassword(log: string, archive: string): boolean {
  const messages = log.replaceAll(archive, '')
  return /^(?:Open )?(?:ERROR:[ :]*(?:[^:\n]*\. )?|Cannot open encrypted archive\. )Wrong password/m.test(messages)
}
