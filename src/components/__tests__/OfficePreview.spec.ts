import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import { nextTick } from 'vue'
import OfficePreview from '../OfficePreview.vue'

it('names the table, its columns and its rows', () => {
  const row = Array.from({ length: 28 }, (_, index) => String(index))
  const sheet = { name: 'Budget', rows: [row, row], cut: false, isChart: false, isHidden: false }
  const table = mount(OfficePreview, { props: { sheets: [sheet] } }).get('table')
  expect(table.attributes('aria-label')).toBe('Budget')
  const columns = table.findAll('th[scope="col"]').map((header) => header.text())
  expect([columns.length, columns[0], columns[25], columns[26], columns[27]]).toEqual([28, 'A', 'Z', 'AA', 'AB'])
  expect(table.findAll('th[scope="row"]').map((header) => header.text())).toEqual(['1', '2'])
})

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
