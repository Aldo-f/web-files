/** The characters from byte 128 on, in code pages that the browser can't decode. */
const DOS_437 =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐' +
  '└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0'
const DOS_850 =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐' +
  '└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00ad±‗¾¶§÷¸°¨·¹³²■\u00a0'

const FIRST_SPECIAL = 128
const WINDOWS_1252 = new TextDecoder('windows-1252').decode(
  Uint8Array.from({ length: FIRST_SPECIAL }, (_, index) => FIRST_SPECIAL + index),
)

function encode(password: string, codePage: string): Uint8Array | null {
  const bytes = [...password].map((character) => {
    const code = character.codePointAt(0)!
    if (code < FIRST_SPECIAL) return code
    const index = codePage.indexOf(character)
    return index < 0 ? null : FIRST_SPECIAL + index
  })
  return bytes.includes(null) ? null : Uint8Array.from(bytes as number[])
}

/**
 * The bytes a password can stand for in a zip, most likely first. The zip format doesn't say
 * how to store letters such as é, so older programs use the code page of the computer.
 */
export function passwordForms(password: string): Uint8Array[] {
  const forms = [
    new TextEncoder().encode(password),
    ...[WINDOWS_1252, DOS_850, DOS_437].map((codePage) => encode(password, codePage)),
  ].filter((form) => form !== null)
  const unique = new Map(forms.map((form) => [form.join(), form]))
  return [...unique.values()]
}
