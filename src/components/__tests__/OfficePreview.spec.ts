import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import { nextTick } from 'vue'
import OfficePreview from '../OfficePreview.vue'

it('marks hidden sheets, and says when a sheet is a chart', async () => {
  const sheet = { rows: [['1']], cut: false, isChart: false, isHidden: false }
  const page = mount(OfficePreview, {
    props: { sheets: [{ ...sheet, name: 'Data' }, { ...sheet, name: 'Notes', isHidden: true }, { ...sheet, name: 'Plot', rows: [], isChart: true }] },
  })
  const buttons = page.findAll('button')
  expect(buttons.map((button) => button.text())).toEqual(['Data', 'Notes (hidden)', 'Plot'])
  await buttons[2]!.trigger('click')
  await nextTick()
  expect(page.text()).toContain('This sheet is a chart')
})
