// The keys for a file that was just clicked, in the real Safari on a Mac. Safari doesn't give focus
// to a button that is clicked, and no other browser does that. Needs `safaridriver --enable`.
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
const button = (text, inside = 'body') => run(
  `return [...document.querySelectorAll(arguments[1] + ' button')].find((one) => one.textContent.trim() === arguments[0] && one.checkVisibility())`, text, inside,
)
const clickOn = async (text, inside) => pointAt((await until(() => button(text, inside)))[ELEMENT])
const isRenaming = () => run(`return !!document.querySelector('dialog[open] input')`)

try {
  await ask('POST', `${session}/window/rect`, { width: 1400, height: 900 })
  await ask('POST', `${session}/url`, { url: address })
  for (const name of ['a', 'b', 'c', 'd']) {
    await clickOn('New text file')
    const field = await until(async () => (await find('dialog[open] input'))[0])
    await ask('POST', `${session}/element/${field}/clear`, {})
    await ask('POST', `${session}/element/${field}/value`, { text: name })
    await clickOn('Create file', 'dialog[open]')
    await until(async () => (await names()).some((shown) => shown.startsWith(`${name}.txt`)))
    await until(async () => !(await isRenaming()))
  }
  const order = await names()
  note(`Files: ${order.join(', ')}`)
  const click = async (index) => pointAt((await find('[data-entry]'))[index])

  await click(1)
  note(`Focus after a click on the second file: ${await focused()}`)
  await press(KEYS.F2)
  check('F2 after a click asks for a new name', await until(isRenaming))
  const suggested = await run(`return document.querySelector('dialog[open] input')?.value`)
  check('It is about the file that was clicked', !!suggested && order[1].startsWith(suggested), suggested)
  await press(KEYS.Escape)
  await until(async () => !(await isRenaming()))

  await click(1)
  await press(KEYS.ArrowDown)
  check('The arrow goes on from the file that was clicked', await until(async () => (await focused()) === order[2]), await focused())

  const box = (await find('[data-row] input[type=checkbox]'))[1]
  await pointAt(box)
  await press(KEYS.ArrowDown)
  check('Also after a click on its checkbox', await until(async () => (await focused()) === order[2]), await focused())
  await pointAt(box)

  await click(1)
  await press(KEYS.Delete)
  const isGone = await until(async () => (await names()).length === order.length - 1)
  const left = await names()
  check('Delete removes the file that was clicked, and no other', isGone && !left.includes(order[1]), left.join(', '))
} catch (error) {
  check('The check could be done', false, error.message)
} finally {
  await ask('DELETE', session).catch(() => {})
  driver.kill()
}
finish('Safari on a Mac')
