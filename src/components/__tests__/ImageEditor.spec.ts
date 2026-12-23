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
