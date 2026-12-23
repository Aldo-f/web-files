import { File as NodeFile } from 'node:buffer'
import { mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import { checksum } from '@/lib/checksum'
import { fileEntry } from '@/lib/folders'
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

it('names the algorithm that it calculates, also after an error', async () => {
  const { box, says } = await open('hello')
  expect(box.get('button').text()).toBe('Calculate SHA-256')

  const md5 = await checksum(text('hello'), 'MD5')
  await box.setProps({ entry: { ...text('hello'), writeTo: () => Promise.reject(new Error('Unreadable')) } })
  await box.get('.field').setValue(md5)
  await vi.waitFor(() => expect(box.get('button').text()).toBe('Calculate MD5'))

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
