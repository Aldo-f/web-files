// What NVDA says in the text editor, next to what it says in an ordinary text area with the same text.
import { chromium } from '@playwright/test'
import { nvda } from '@guidepup/guidepup'
import { check, finish, note } from './report.mjs'

const [address] = process.argv.slice(2)
const NAME = 'Contents of notes.txt'
const TEXT = Array.from({ length: 200 }, (_, line) => `line ${line + 1} apple banana`).join('\n')

const browser = await chromium.launch({ channel: 'msedge', headless: false, args: ['--force-renderer-accessibility'] })
const page = await browser.newPage()

async function openEditor() {
  await page.goto(address)
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Open files' }).first().click()
  await (await chooser).setFiles([{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from(TEXT) }])
  await page.getByRole('textbox', { name: NAME }).waitFor()
}

async function openTextArea() {
  await page.goto('about:blank')
  await page.evaluate(([name, text]) => {
    document.title = 'Text area'
    const area = Object.assign(document.createElement('textarea'), { ariaLabel: name, value: text, rows: 20, cols: 60 })
    document.body.append(document.createElement('button'), area)
    area.setSelectionRange(0, 0)
  }, [NAME, TEXT])
}

/** Everything that is said after a key. */
async function hear(action) {
  await nvda.clearSpokenPhraseLog()
  await action()
  return (await nvda.spokenPhraseLog()).filter(Boolean).join(' | ')
}
/** Waits until nothing more is said. */
const key = (name) => () => nvda.press(name, { capture: true })
/** A text area can say its whole contents. */
const brief = (text) => (text.length > 240 ? `${text.slice(0, 80)} … ${text.slice(-160)}` : text)

/** What a person has to hear, whatever the words around it are. */
const STEPS = [
  ['Focus', () => nvda.perform(nvda.keyboardCommands.reportCurrentFocus, { capture: true }), /Contents of notes\.txt.*(edit|multi)/is],
  ['Down: the next line', key('ArrowDown'), /line 2 apple/i],
  ['Down again', key('ArrowDown'), /line 3 apple/i],
  ['Right: a letter', key('ArrowRight'), /^\W*i\b/i],
  ['Control + Right: a word', key('Control+ArrowRight'), /3|line/i],
  ['Shift + End: what is selected', key('Shift+End'), /apple banana.*selected|selected.*apple banana/is],
  ['Control + End: the last line', key('Control+End'), /line 200|blank/i],
  ['Backspace: the letter that goes', key('Backspace'), /\ba\b/i],
  ['Up: the line above', key('ArrowUp'), /line 199 apple/i],
]

const heard = {}
try {
  await nvda.start({ capture: 'initial' })
  for (const [where, open] of [['text area', openTextArea], ['editor', openEditor]]) {
    await open()
    await page.bringToFront()
    await page.getByRole('textbox', { name: NAME }).focus()
    // What is said while the page opens isn't about the text.
    await nvda.press('Control', { capture: true })
    heard[where] = []
    for (const [, action] of STEPS) heard[where].push(await hear(action))
  }
  for (const [index, [name, , wanted]] of STEPS.entries()) {
    const [before, now] = [heard['text area'][index], heard.editor[index]]
    note(`**${name}** — text area: “${brief(before)}” — editor: “${brief(now)}”`)
    check(name, wanted.test(now) || !wanted.test(before), wanted.test(before) ? '' : 'the text area does not say it either')
  }

  const find = await hear(key('Control+f'))
  check('Control + F goes to the field to search in', /find/i.test(find), find)
  await nvda.type('line 42')
  const match = await hear(key('Enter'))
  check('Enter says what was found', /line 42/i.test(match), match)
  const go = await hear(key('Control+g'))
  check('Control + G asks for a line number', /line number/i.test(go), go)
  await nvda.type('120')
  const line = await hear(key('Enter'))
  check('Enter says the line that it goes to', /line 120 apple/i.test(line), line)
  const next = await hear(key('Tab'))
  check('Tab leaves the text', /find and replace/i.test(next), next)
} catch (error) {
  check('The check could be done', false, `${error.message} ${error.cause ?? ''}`)
  note(JSON.stringify(heard, null, 2))
} finally {
  await nvda.stop().catch(() => {})
  await browser.close()
}
finish('NVDA')
