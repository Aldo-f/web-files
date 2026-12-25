import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDialogs } from '@/composables/useDialogs'
import { useFiles } from '@/composables/useFiles'
import { fileEntry, type Entry } from '@/lib/folders'
import FileList from '../FileList.vue'

const files = useFiles()
const { question } = useDialogs()
const dialogs = { extract: vi.fn(), convert: vi.fn(), compare: vi.fn(), combine: vi.fn(), copy: vi.fn(), move: vi.fn(), restore: vi.fn(), rename: vi.fn(([entry]: Entry[]) => files.rename(entry!)) }
let wrapper: ReturnType<typeof mount>

/** Safari on a Mac gives focus to the list, and not to the button that is clicked. */
async function clickLikeSafari(selector: string, position: number) {
  const list = wrapper.get<HTMLElement>('.list')
  list.element.focus()
  await wrapper.findAll(selector)[position]!.trigger('click')
  await flushPromises()
  list.element.focus()
  return list
}

const nameAt = (position: number) => wrapper.findAll('[data-entry] .label')[position]!.text()

beforeEach(async () => {
  Element.prototype.checkVisibility ??= () => true
  await files.openUploads(['a.txt', 'b.txt', 'c.txt'].map((name) => fileEntry(new File(['text'], name))))
  wrapper = mount(FileList, { props: { search: '', grid: false, dialogs }, attachTo: document.body })
})
afterEach(async () => {
  wrapper.unmount()
  question.value?.answer(null)
  await flushPromises()
  await files.removeLocation(files.current.value!)
})

describe('keys on the list after a click on a file', () => {
  it('renames that file with F2', async () => {
    const list = await clickLikeSafari('[data-entry]', 2)
    const name = nameAt(2)
    await list.trigger('keydown', { key: 'F2' })
    await vi.waitFor(() => expect(question.value?.input?.value).toBe(name))
  })

  it('deletes that file with Delete', async () => {
    const list = await clickLikeSafari('[data-entry]', 1)
    const name = nameAt(1)
    await list.trigger('keydown', { key: 'Delete' })
    await vi.waitFor(() => expect(files.entries.value).toHaveLength(2))
    expect(files.entries.value.map((entry) => entry.name)).not.toContain(name)
  })

  it('goes on from that file with the arrow keys, also after a click on its checkbox', async () => {
    for (const selector of ['[data-entry]', '[data-row] input']) {
      const list = await clickLikeSafari(selector, 1)
      await list.trigger('keydown', { key: 'ArrowDown' })
      expect(document.activeElement?.textContent).toBe(wrapper.findAll('[data-entry]')[2]!.element.textContent)
    }
  })

  it('deletes nothing in a folder that was just opened', async () => {
    const folder = await files.here.value!.createFolder('Work')
    await folder.createFolder('Work')
    await files.refresh()
    await flushPromises()
    const list = await clickLikeSafari('[data-entry]', 0)
    await vi.waitFor(() => expect(files.path.value).toHaveLength(2))
    await flushPromises()
    list.element.focus()
    await list.trigger('keydown', { key: 'Delete' })
    await flushPromises()
    expect(files.entries.value).toHaveLength(1)
  })

  it('deletes nothing after a click beside the files', async () => {
    const list = await clickLikeSafari('[data-entry]', 1)
    await list.trigger('click')
    await list.trigger('keydown', { key: 'Delete' })
    await flushPromises()
    expect(files.entries.value).toHaveLength(3)
  })
})
