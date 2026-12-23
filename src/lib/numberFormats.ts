/** Formats that Excel only writes as a number. Dates are left out, because they are read as dates. */
const BUILT_IN: Record<number, string> = {
  1: '0',
  2: '0.00',
  3: '#,##0',
  4: '#,##0.00',
  9: '0%',
  10: '0.00%',
  18: 'h:mm AM/PM',
  19: 'h:mm:ss AM/PM',
  20: 'h:mm',
  21: 'h:mm:ss',
  37: '#,##0;-#,##0',
  38: '#,##0;-#,##0',
  39: '#,##0.00;-#,##0.00',
  40: '#,##0.00;-#,##0.00',
  45: 'mm:ss',
  46: '[h]:mm:ss',
  47: 'mm:ss.0',
}

export const builtInFormat = (id: number) => BUILT_IN[id]

/** Excel doesn't allow more. */
const MAX_LENGTH = 255
const DAY = 24 * 60 * 60
const two = (value: number) => String(value).padStart(2, '0')

/** Leaves out text in quotes, escaped characters, colors, languages and AM or PM. */
const onlyCodes = (format: string) =>
  format
    .replace(/"[^"]*"|[\\_*]./g, '')
    .replace(/\[(?!h+\]|m+\]|s+\])[^\]]*\]/gi, '')
    .replace(/AM\/PM|A\/P/gi, '')
    .toLowerCase()

/** A time of the day, or null when the format also has a date in it, or no time at all. */
function formatTime(value: number, format: string, locale: string): string | null {
  const codes = onlyCodes(format.split(';')[0]!)
  if (/[^hms[\]:.,0\s]/.test(codes) || !/[hs]|\[m/.test(codes) || /mmm/.test(codes)) return null
  const elapsed = /\[([hms])/.exec(codes)?.[1]
  const seconds = Math.round(Math.abs(value) * DAY)
  const [hours, minutes, rest] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
  const hasSeconds = codes.includes('s')
  if (elapsed) {
    const parts = {
      h: [hours, two(minutes), ...(hasSeconds ? [two(rest)] : [])],
      m: [hours * 60 + minutes, ...(hasSeconds ? [two(rest)] : [])],
      s: [seconds],
    }[elapsed]!
    return (value < 0 ? '-' : '') + parts.join(':')
  }
  if (value < 0) return null
  if (!codes.includes('h')) return `${two(minutes)}:${two(rest)}`
  return new Intl.DateTimeFormat(locale, { timeStyle: hasSeconds ? 'medium' : 'short', timeZone: 'UTC' }).format(
    (seconds % DAY) * 1000,
  )
}

/** One part of a number format: text in quotes, an escaped character, space, a currency, a color, digits, % or a sign. */
const NUMBER_PART =
  /"([^"]*)"|\\(.)|[_*].|\[\$([^\]-]*)[^\]]*\]|\[(?:black|blue|cyan|green|magenta|red|white|yellow|color ?\d+)\]|([#0?][#0?,]*(?:\.[#0?]*)?,*|\.[#0?]+)|([^a-z0-9#?.,/@"[\]])/giy

interface NumberPattern {
  before: string
  digits: string
  after: string
}

function parseSection(section: string): NumberPattern | null {
  const pattern = { before: '', digits: '', after: '' }
  let end = 0
  for (const [part, quoted, escaped, currency, digits, sign] of section.matchAll(NUMBER_PART)) {
    end += part.length
    if (digits && pattern.digits) return null
    if (digits) pattern.digits = digits
    else pattern[pattern.digits ? 'after' : 'before'] += quoted ?? escaped ?? currency ?? sign ?? ''
  }
  // The rest is something that isn't supported, such as a fraction or a condition.
  return end === section.length ? pattern : null
}

function formatDigits(value: number, digits: string, locale: string): string | null {
  const scale = /,*$/.exec(digits)![0].length
  const [whole = '', decimals = ''] = digits.slice(0, digits.length - scale).split('.')
  const zeros = (text: string) => text.split('0').length - 1
  if (zeros(whole) > 20 || decimals.length > 20) return null
  // Only a 0 in the format shows a zero.
  if (!value && !zeros(digits)) return ''
  return (value / 1000 ** scale).toLocaleString(locale, {
    useGrouping: whole.includes(','),
    minimumIntegerDigits: Math.max(1, zeros(whole)),
    minimumFractionDigits: zeros(decimals),
    maximumFractionDigits: decimals.length,
  })
}

/** Splits at each ; that isn't in quotes or escaped. */
const splitSections = (format: string) =>
  (format.match(/(?:"[^"]*"|\\.|[^;])+|;/g) ?? []).reduce<string[]>(
    (sections, part) => {
      if (part === ';') sections.push('')
      else sections[sections.length - 1] += part
      return sections
    },
    [''],
  )

/** Shows a number the way the cell asks for, or gives null when it can't. */
export function formatNumber(value: number, format: string, locale: string): string | null {
  if (format.length > MAX_LENGTH) return null
  const time = formatTime(value, format, locale)
  if (time !== null) return time
  const sections = splitSections(format)
  const hasNegative = value < 0 && sections.length > 1
  const section = value === 0 && sections.length > 2 ? sections[2]! : sections[hasNegative ? 1 : 0]!
  const pattern = parseSection(section)
  if (!pattern) return null
  const { before, digits, after } = pattern
  // Only text, such as the "-" that is shown for zero. A cell that would look empty keeps its number.
  if (!digits) return (before + after).trim() || null
  const percent = 100 ** ((before + after).split('%').length - 1)
  const shown = formatDigits(Math.abs(value) * percent, digits, locale)
  if (shown === null) return null
  const isNegative = value < 0 && !hasNegative && /[^0.,\s]/.test(shown)
  return ((isNegative ? '-' : '') + before + shown + after).trim() || null
}
