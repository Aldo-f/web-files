import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import { useFiles } from '@/composables/useFiles'
import { FakeDisk } from '@/lib/__tests__/fakeDisk'
import { t } from '@/i18n'
import { fileEntry } from '@/lib/folders'
import FilePane from '../FilePane.vue'

enableAutoUnmount(afterEach)

const editor = vi.hoisted(() => ({ makeFile: vi.fn() }))
const form = vi.hoisted(() => ({ findForm: vi.fn(async (): Promise<unknown> => null), save: vi.fn() }))

vi.mock('@/lib/pdfForm', () => ({
  findForm: form.findForm,
  openForm: async () => ({ count: 0, hasScripts: false, save: form.save, close() {} }),
}))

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

it('blocks a form from the click on Save until the PDF is saved', async () => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }))
  form.findForm.mockResolvedValueOnce({ kind: 'fields', signed: false })
  const files = useFiles()
  await files.openUploads([fileEntry(new File(['old'], 'form.pdf'))])
  const pane = mount(FilePane)
  await vi.waitFor(() => expect(pane.find('.form .pages').exists()).toBe(true))
  await pane.find('.form .pages').trigger('input')

  let finish = (_: File) => {}
  form.save.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
  const isBlocked = () => pane.find('.form').attributes('inert') === 'true'
  expect(isBlocked()).toBe(false)
  await pane.find('.form footer button').trigger('click')
  await pane.find('.form footer button').trigger('click')
  await flushPromises()
  expect(isBlocked()).toBe(true)
  expect(pane.findAll('.pdf-bar button').every((button) => button.attributes('disabled') !== undefined)).toBe(true)
  expect(form.save).toHaveBeenCalledOnce()

  finish(new File(['new'], 'form.pdf'))
  await vi.waitFor(() => expect(files.editorChanged.value).toBe(false))
  expect(await (await files.opened.value!.read()).text()).toBe('new')
})

it('keeps a form open when it can’t be saved', async () => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }))
  form.findForm.mockResolvedValueOnce({ kind: 'fields', signed: false })
  const files = useFiles()
  await files.openUploads([fileEntry(new File(['old'], 'gone.pdf'))])
  const pane = mount(FilePane)
  await vi.waitFor(() => expect(pane.find('.form .pages').exists()).toBe(true))
  await pane.find('.form .pages').trigger('input')
  form.save.mockRejectedValueOnce(new DOMException('', 'NotReadableError'))
  await pane.find('.form footer button').trigger('click')
  await vi.waitFor(() => expect(pane.find('.form [role="alert"]').exists()).toBe(true))
  expect(pane.find('.form').attributes('inert')).not.toBe('true')
  expect(pane.find('.form footer button').attributes('disabled')).toBeUndefined()
  expect(files.editorChanged.value).toBe(true)
  files.editorChanged.value = false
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
  const text = () => pane.element.querySelector('.editor .area')?.shadowRoot?.querySelector('.cm-content')
  // The editor is loaded first, which takes long on a busy computer.
  await vi.waitFor(() => expect(text()).toBeTruthy(), { timeout: 10_000 })
  expect(text()!.getAttribute('aria-readonly')).toBe('true')
  expect(pane.text()).toContain('doesn’t allow changes in this folder')
  expect(pane.text()).not.toContain('Save')
})

it('says that an Office file has a password instead of that it is damaged', async () => {
  const files = useFiles()
  const signature = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
  await files.openUploads([fileEntry(new File([signature], 'locked.docx'))])
  const pane = mount(FilePane)
  await vi.waitFor(() => expect(pane.text()).toContain(t.value.officeLocked))
  expect(pane.text()).not.toContain(t.value.previewFailed)

  await files.openUploads([fileEntry(new File(['not a zip'], 'damaged.docx'))])
  await vi.waitFor(() => expect(pane.text()).toContain(t.value.previewFailed))
})
