import { mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import ImageEditor from '../ImageEditor.vue'

vi.stubGlobal('ResizeObserver', class {
  observe() {}
  disconnect() {}
})

it('has working tools only after the whole photo is loaded', async () => {
  const editor = mount(ImageEditor, {
    props: { name: 'a.png', url: 'blob:a', mime: 'image/png', changed: false, saving: false },
  })
  const areDisabled = () =>
    ['Rotate left', 'Rotate right', 'Crop', 'Resize'].map(
      (name) => editor.get(`[aria-label="${name}"]`).attributes('disabled') !== undefined,
    )
  expect(areDisabled()).toEqual([true, true, true, true])
  await editor.get('img').trigger('load')
  expect(areDisabled()).toEqual([false, false, false, false])
})
