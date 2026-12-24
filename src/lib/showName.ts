/** Characters that change the text direction, so "cod.exe" can look like "exe.doc". */
export const DIRECTION = /[\u202a-\u202e\u2066-\u2069]/
/** Letters that are written from right to left, such as Hebrew and Arabic. */
const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u

/** A name with its letters in their real order. Only to look at: the file keeps its exact name. */
export const showName = (name: string) => name.replace(new RegExp(DIRECTION, 'g'), '\ufffd')

/** A name inside a sentence, kept apart when it could change the order of the words around it. */
export const nameInText = (name: string) =>
  DIRECTION.test(name) || RIGHT_TO_LEFT.test(name) ? `\u2068${showName(name)}\u2069` : name
