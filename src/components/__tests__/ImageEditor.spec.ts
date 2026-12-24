import { mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import ImageEditor from '../ImageEditor.vue'

vi.stubGlobal('ResizeObserver', class {
  observe() {}
  disconnect() {}
})

it('has working tools only after the whole photo is loaded', async () => {
  const editor = mount(ImageEditor, {
    props: { name: 'a.png', url: 'blob:a', file: new File([], 'a'), mime: 'image/png', changed: false, saving: false },
  })
  const areDisabled = () =>
    ['Rotate left', 'Rotate right', 'Crop', 'Resize'].map(
      (name) => editor.get(`[aria-label="${name}"]`).attributes('disabled') !== undefined,
    )
  expect(areDisabled()).toEqual([true, true, true, true])
  await editor.get('img').trigger('load')
  expect(areDisabled()).toEqual([false, false, false, false])
})

it.each([
  ['data:image/webp;base64,a', true],
  ['data:image/png;base64,a', false],
])('has tools for WebP only when the browser can write it: %s', (written, hasTools) => {
  const write = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(written)
  const editor = mount(ImageEditor, {
    props: { name: 'a.webp', url: 'blob:a', file: new File([], 'a'), mime: 'image/webp', changed: false, saving: false },
  })
  expect(editor.find('footer').exists()).toBe(hasTools)
  expect(editor.text().includes('can’t save WebP')).toBe(!hasTools)
  write.mockRestore()
})

it('still saves a turned JPG when its original can no longer be read', async () => {
  const context = { translate() {}, rotate() {}, drawImage() {} } as unknown as CanvasRenderingContext2D
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(new Blob(['drawn'], { type: 'image/jpeg' })))
  const file = new File(['old'], 'a.jpg')
  file.arrayBuffer = () => Promise.reject(new DOMException('', 'NotReadableError'))
  const editor = mount(ImageEditor, {
    props: { name: 'a.jpg', url: 'blob:a', file, mime: 'image/jpeg', changed: false, saving: false },
  })
  await editor.get('img').trigger('load')
  await editor.get('[aria-label="Rotate right"]').trigger('click')
  const saved = await (editor.vm as unknown as { makeFile(): Promise<File | null> }).makeFile()
  expect(await saved?.text()).toBe('drawn')
  vi.restoreAllMocks()
})
