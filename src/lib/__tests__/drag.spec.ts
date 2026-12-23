import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { followDrag } from '../drag'

const element = document.createElement('div')
element.setPointerCapture = () => {}
let log: string[] = []
let down: number[] = []

function send(type: string, pointerId: number, clientX: number, pointerType = 'touch') {
  element.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId, pointerType, clientX, clientY: 0 }))
}
const press = (id: number, x: number, type?: string) => (down.push(id), send('pointerdown', id, x, type))
const move = (id: number, x: number, type?: string) => send('pointermove', id, x, type)
const lift = (id: number, x: number, type?: string) => {
  down = down.filter((other) => other !== id)
  send('pointerup', id, x, type)
}

beforeEach(() => {
  log = []
  document.body.append(element)
  element.onpointerdown = (event) =>
    followDrag(event, () => {
      log.push(`start ${event.clientX}`)
      return { move: ({ clientX }) => log.push(`${clientX}`), end: () => log.push('end') }
    })
})
afterEach(() => down.forEach((id) => lift(id, 0)))

const line = ['start 100', '105', '150', '200', 'end']
function draw(id: number, type?: string) {
  press(id, 100, type)
  for (const x of [105, 150, 200]) move(id, x, type)
  lift(id, 200, type)
}

describe('following a drag', () => {
  it.each(['touch', 'mouse', 'pen'])('works with one %s', (type) => {
    draw(1, type)
    expect(log).toEqual(line)
  })

  it('ignores a hand that was there first, also for the next line', () => {
    press(1, 500)
    draw(2)
    move(1, 560)
    draw(3)
    lift(1, 560)
    expect(log).toEqual([...line, ...line])
  })

  it('ignores a second finger during the drag', () => {
    press(1, 100)
    move(1, 105)
    press(2, 500)
    move(1, 150)
    move(2, 600)
    lift(2, 600)
    move(1, 200)
    lift(1, 200)
    expect(log).toEqual(line)
  })

  it('counts a tap when it is lifted, but not the hand that rests next to it', () => {
    press(1, 500)
    press(2, 100)
    expect(log).toEqual([])
    lift(2, 100)
    expect(log).toEqual(['start 100', 'end'])
    lift(1, 500)
    expect(log).toHaveLength(2)
  })

  it('does not count a touch that the browser cancels', () => {
    press(1, 100)
    send('pointercancel', 1, 100)
    draw(1)
    expect(log).toEqual(line)
  })

  it('lets a pen take over from a hand', () => {
    press(1, 500)
    move(1, 530)
    draw(2, 'pen')
    move(1, 600)
    expect(log).toEqual(['start 500', '530', 'end', ...line])
  })

  it('ends when the element disappears', () => {
    press(1, 100, 'mouse')
    element.remove()
    window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }))
    expect(log).toEqual(['start 100', 'end'])
  })
})
