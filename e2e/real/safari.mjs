// The keys for a file that was just clicked, in the real Safari on a Mac. Safari didn't always give
// focus to a button that is clicked, and no other browser does that. Needs `safaridriver --enable`.
import { spawn } from 'node:child_process'
import { check, finish, note, until } from './report.mjs'

const [address] = process.argv.slice(2)
const PORT = 4555
const DRIVER = `http://localhost:${PORT}`
const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf'
const KEYS = { F2: '\uE032', Delete: '\uE017', ArrowDown: '\uE015', Escape: '\uE00C' }

const driver = spawn('safaridriver', ['--port', String(PORT)], { stdio: 'inherit' })

async function ask(method, path, body) {
  const response = await fetch(DRIVER + path, { method, body: body && JSON.stringify(body), headers: { 'content-type': 'application/json' } })
  const { value } = await response.json()
  if (!response.ok) throw new Error(`${path}: ${value.error} ${value.message}`)
  return value
}

await until(() => fetch(`${DRIVER}/status`).then(({ ok }) => ok, () => false))
const { sessionId, capabilities } = await ask('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari' } } })
const session = `/session/${sessionId}`
note(`Safari ${capabilities.browserVersion} on ${capabilities.platformName}`)

const run = (script, ...args) => ask('POST', `${session}/execute/sync`, { script, args })
const find = async (selector) => (await ask('POST', `${session}/elements`, { using: 'css selector', value: selector })).map((one) => one[ELEMENT])
const pointAt = (id) => ask('POST', `${session}/actions`, {
  actions: [{
    type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' },
    actions: [
      { type: 'pointerMove', duration: 50, origin: { [ELEMENT]: id }, x: 0, y: 0 },
      { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 },
    ],
  }],
})
const press = (...keys) => ask('POST', `${session}/actions`, {
  actions: [{ type: 'key', id: 'keyboard', actions: keys.flatMap((value) => [{ type: 'keyDown', value }, { type: 'keyUp', value }]) }],
})
const names = () => run(`return [...document.querySelectorAll('[data-entry]')].map((button) => button.textContent.trim())`)
const focused = () => run(`const { activeElement } = document; return activeElement.matches('[data-entry]') ? activeElement.textContent.trim() : activeElement.tagName + '.' + activeElement.className`)
const isRenaming = () => run(`return !!document.querySelector('dialog[open] input')`)

try {
  await ask('POST', `${session}/window/rect`, { width: 1400, height: 900 })
  await ask('POST', `${session}/url`, { url: address })
  await until(() => run(`return !!document.querySelector('input[type=file]')`))
  // A page can't answer the window of the Mac that asks for files.
  await run(`
    const files = new DataTransfer()
    for (const name of ['a', 'b', 'c', 'd', 'e']) files.items.add(new File([name], name + '.txt'))
    const input = document.querySelector('input[type=file]')
    input.files = files.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  `)
  await until(async () => (await names()).length === 5)
  const order = await names()
  note(`Files: ${order.join(', ')}`)
  const click = async (index) => pointAt((await find('[data-entry]'))[index])

  /** What the older Safari of the report did: the list has focus after a click, and not the button. */
  const focusList = () => run(`
    const list = document.querySelector('[data-entry]').closest('[tabindex="-1"]')
    list.focus()
    return document.activeElement === list
  `)

  await click(1)
  note(`Focus after a click on the second file: ${await focused()}`)
  for (const [where, prepare] of [['after a click', () => true], ['with focus on the list', focusList]]) {
    const before = await names()
    const clickAndPrepare = async (index) => {
      await click(index)
      return prepare()
    }

    check(`${where}: the file was clicked`, await clickAndPrepare(1))
    await press(KEYS.F2)
    check(`${where}: F2 asks for a new name`, await until(isRenaming))
    const suggested = await run(`return document.querySelector('dialog[open] input')?.value`)
    check(`${where}: it is about that file`, !!suggested && before[1].endsWith(suggested), suggested)
    await press(KEYS.Escape)
    await until(async () => !(await isRenaming()))

    await clickAndPrepare(1)
    await press(KEYS.ArrowDown)
    check(`${where}: the arrow goes on from that file`, await until(async () => (await focused()) === before[2]), await focused())

    const box = (await find('[data-row] input[type=checkbox]'))[1]
    await pointAt(box)
    await prepare()
    await press(KEYS.ArrowDown)
    check(`${where}: also from its checkbox`, await until(async () => (await focused()) === before[2]), await focused())
    await pointAt(box)

    await clickAndPrepare(1)
    await press(KEYS.Delete)
    const isGone = await until(async () => (await names()).length === before.length - 1)
    const left = await names()
    check(`${where}: Delete removes that file and no other`, isGone && !left.includes(before[1]), left.join(', '))
  }
} catch (error) {
  check('The check could be done', false, error.message)
} finally {
  await ask('DELETE', session).catch(() => {})
  driver.kill()
}
finish('Safari on a Mac')
