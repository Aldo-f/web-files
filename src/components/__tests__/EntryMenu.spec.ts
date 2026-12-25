import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { entryActions } from '@/composables/useEntryActions'
import { fileEntry } from '@/lib/folders'
import EntryMenu from '../EntryMenu.vue'

const dialogs = { extract: vi.fn(), combine: vi.fn(), convert: vi.fn(), compare: vi.fn(), copy: vi.fn(), move: vi.fn(), restore: vi.fn(), rename: vi.fn() }

describe('the menu of a file', () => {
  it.each([
    ['book.epub', 'Open as archive', true],
    ['a.txt', 'Open as archive', false],
    ['a.zip', 'Open as archive', false],
    ['film.mp4.002', 'Join pieces', true],
    ['movie.zip.001', 'Extract', false],
  ])('for %s: "%s" is %s, and every action of the bar is in it', async (name, label, isThere) => {
    const actions = entryActions([fileEntry(new File(['x'], name))], dialogs)
    // The menu goes to this part of the page.
    document.body.innerHTML = '<main></main>'
    const wrapper = mount(EntryMenu, { props: { name, count: 1, actions, x: 0, y: 0 } })
    await flushPromises()
    const labels = [...document.querySelectorAll('[role=menuitem] span')].map(({ textContent }) => textContent)
    wrapper.unmount()
    expect(labels.includes(label)).toBe(isThere)
    expect(labels).toEqual(expect.arrayContaining(actions.map((action) => action.label)))
  })
})
