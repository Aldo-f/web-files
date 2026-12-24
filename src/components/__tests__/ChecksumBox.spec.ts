import { File as NodeFile } from 'node:buffer'
import { mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import { checksum } from '@/lib/checksum'
import { fileEntry, type FileEntry } from '@/lib/folders'
import ChecksumBox from '../ChecksumBox.vue'

const MATCH = 'They match. The download is intact.'
const NO_MATCH = 'They don’t match. The file is damaged or not the one you expected.'

// The files of jsdom can't be read in parts.
const text = (contents: string) => fileEntry(new NodeFile([contents], 'a.txt') as unknown as File)

async function open(contents: string) {
  const box = mount(ChecksumBox, { props: { entry: text(contents) } })
  const says = (message: string) => vi.waitFor(() => expect(box.get('[role=status]').text()).toBe(message), 4000)
  return { box, says }
}

it.each(['MD5', 'SHA-1', 'SHA-512'] as const)('compares a pasted %s again after a save', async (algorithm) => {
  const { box, says } = await open('hello')
  await box.get('.field').setValue(await checksum(text('hello2'), algorithm))
  await says(NO_MATCH)

  await box.setProps({ entry: text('hello2') })
  await says(MATCH)
  expect(box.get('.result').text()).toContain(algorithm)
})

it('marks the field when it holds no checksum, and points to the message', async () => {
  const { box, says } = await open('hello')
  const field = box.get('.field')
  expect(field.attributes('aria-invalid')).toBe('false')
  await field.setValue('not a checksum')
  expect(field.attributes('aria-invalid')).toBe('true')
  const message = field.attributes('aria-describedby')!.split(' ').at(-1)
  expect(box.get('[role=status]').attributes('id')).toBe(message)
  await field.setValue(await checksum(text('hello'), 'SHA-256'))
  expect(field.attributes('aria-invalid')).toBe('false')
  await says(MATCH)
})

it('names the algorithm that it calculates, also after an error', async () => {
  const { box, says } = await open('hello')
  expect(box.get('button').text()).toBe('Show the code of this file (SHA-256)')

  const md5 = await checksum(text('hello'), 'MD5')
  await box.setProps({ entry: { ...text('hello'), writeTo: () => Promise.reject(new Error('Unreadable')) } })
  await box.get('.field').setValue(md5)
  await vi.waitFor(() => expect(box.get('button').text()).toBe('Show the code of this file (MD5)'))

  await box.setProps({ entry: text('hello') })
  await says(MATCH)
})

it('compares with the line of the file in a list, and never blames it for another line', async () => {
  const { box, says } = await open('hello')
  const right = await checksum(text('hello'), 'SHA-256')
  const wrong = await checksum(text('other'), 'SHA-256')
  const field = box.get('.field')

  await field.setValue(`${wrong}  b.txt\n${right}  a.txt`)
  expect(field.element).toHaveProperty('value', `${wrong}  b.txt\n${right}  a.txt`)
  await says(MATCH)
  await field.setValue(`${right}  b.txt\n${wrong}  a.txt`)
  await says(NO_MATCH)
  await field.setValue(`${wrong}  b.txt\n${right}  c.txt`)
  await says(MATCH)
  await field.setValue(`${wrong}  b.txt\n${await checksum(text('third'), 'SHA-256')}  c.txt`)
  await says('This list has several checksums. Paste only the one for this file.')
})

it('shows how far it is, and stops when asked or when the file is closed', async () => {
  // Every part takes longer than the page may wait.
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 100))
  const signals: AbortSignal[] = []
  const endless: FileEntry = {
    ...text('hello'),
    size: 10,
    async writeTo(target, signal) {
      signals.push(signal!)
      const writer = target.getWriter()
      await writer.write(new Uint8Array(4))
      await new Promise((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason)))
    },
  }
  const box = mount(ChecksumBox, { props: { entry: endless } })
  await box.get('button').trigger('click')
  await vi.waitFor(() => expect(box.get('.progress').text()).toContain('40%'), 4000)

  await box.get('button').trigger('click')
  expect(signals[0]!.aborted).toBe(true)
  expect(box.get('button').text()).toBe('Show the code of this file (SHA-256)')
  expect(box.get('[role=status]').text()).toBe('')

  await box.get('button').trigger('click')
  await vi.waitFor(() => expect(signals).toHaveLength(2))
  box.unmount()
  expect(signals[1]!.aborted).toBe(true)
  clock.mockRestore()
})
