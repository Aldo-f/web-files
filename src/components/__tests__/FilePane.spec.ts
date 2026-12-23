import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { expect, it, vi } from 'vitest'
import { useFiles } from '@/composables/useFiles'
import { FakeDisk } from '@/lib/__tests__/fakeDisk'
import { fileEntry } from '@/lib/folders'
import FilePane from '../FilePane.vue'

const editor = vi.hoisted(() => ({ makeFile: vi.fn() }))

vi.mock('../PdfEditor.vue', () => ({
  __esModule: true,
  default: defineComponent({
    emits: ['save', 'change'],
    setup(_, { emit, expose }) {
      expose({ makeFile: editor.makeFile })
      return () => h('div', { class: 'pdf-editor' }, [h('button', { onClick: () => emit('save') })])
    },
  }),
}))

it('blocks the page editor from the click on Save until the PDF is saved', async () => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }))
  const files = useFiles()
  await files.openUploads([fileEntry(new File(['old'], 'a.pdf'))])
  const pane = mount(FilePane)
  await vi.waitFor(() => expect(pane.find('.pdf-bar button').exists()).toBe(true))
  await pane.find('.pdf-bar button').trigger('click')
  await vi.waitFor(() => expect(pane.find('.pdf-editor').exists()).toBe(true))
  files.editorChanged.value = true

  let finish = (_: File | null) => {}
  editor.makeFile.mockImplementation(() => new Promise((resolve) => (finish = resolve)))
  // The test page doesn't know inert, so there it is a plain attribute.
  const isBlocked = () => pane.find('.pdf-editor').attributes('inert') === 'true'
  expect(isBlocked()).toBe(false)
  await pane.find('.pdf-editor button').trigger('click')
  await pane.find('.pdf-editor button').trigger('click')
  await flushPromises()
  expect(isBlocked()).toBe(true)
  expect(editor.makeFile).toHaveBeenCalledOnce()

  // For example when it can't be made. The changes are still there.
  finish(null)
  await flushPromises()
  expect(isBlocked()).toBe(false)
  expect(files.editorChanged.value).toBe(true)

  await pane.find('.pdf-editor button').trigger('click')
  await flushPromises()
  finish(new File(['new'], 'a.pdf'))
  await vi.waitFor(() => expect(files.editorChanged.value).toBe(false))
  expect(await (await files.opened.value!.read()).text()).toBe('new')
})

it('only shows a text where the browser blocks changes', async () => {
  const disk = new FakeDisk()
  disk.write('a.txt', 'text')
  vi.stubGlobal('showDirectoryPicker', async () => disk.root)
  const files = useFiles()
  await files.goTo((await files.addDiskFolder())!)
  disk.permission = 'denied'
  await files.open(files.entries.value[0]!)
  const pane = mount(FilePane)
  await vi.waitFor(() => expect(pane.find('.editor textarea').exists()).toBe(true))
  expect(pane.find('.editor textarea').attributes('readonly')).toBeDefined()
  expect(pane.text()).toContain('doesn’t allow changes in this folder')
  expect(pane.text()).not.toContain('Save')
})
