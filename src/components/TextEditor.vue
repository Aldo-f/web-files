<script setup lang="ts">
import { Save, Search } from '@lucide/vue'
import { computed, nextTick, ref, useTemplateRef } from 'vue'
import { t } from '@/i18n'
import { giveFocus } from '@/lib/focus'
import { formatSize } from '@/lib/names'
import { TEXT_LIMIT, type TextContent } from '@/lib/preview'
import { isShortcut } from '@/lib/shortcut'
import { TextHistory, type TextChange } from '@/lib/textHistory'

const props = defineProps<{ name: string; content: TextContent; changed: boolean; saving: boolean }>()
const emit = defineEmits<{ change: []; save: [] }>()

const area = useTemplateRef('area')
const findField = useTemplateRef('findField')
const findButton = useTemplateRef('findButton')
// Text areas use \n for every line, and positions have to match that.
const text = ref(props.content.text.replace(/\r\n?/g, '\n'))
const history = new TextHistory(text.value)

const finding = ref(false)
const find = ref('')
const replacement = ref('')
const matchCase = ref(false)
/** Going from match to match, so Enter in the text goes on instead of typing over the match. */
let isStepping = false

const matches = computed(() => {
  if (!find.value) return []
  // The text is matched literally, so escape what means something in a pattern.
  const pattern = find.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const found = text.value.matchAll(new RegExp(pattern, matchCase.value ? 'g' : 'gi'))
  return Array.from(found, ({ index, 0: match }) => ({ start: index, end: index + match.length }))
})

const isSelected = ({ start, end }: { start: number; end: number }) =>
  area.value?.selectionStart === start && area.value.selectionEnd === end

async function toggleFind() {
  finding.value = !finding.value
  isStepping = false
  await nextTick()
  if (finding.value) findField.value?.focus()
  else area.value?.focus()
}

function select({ start, end }: { start: number; end: number }) {
  const element = area.value
  if (!element) return
  // Browsers scroll to the cursor when a text area gets focus.
  element.blur()
  element.setSelectionRange(start, start)
  element.focus()
  element.setSelectionRange(start, end)
}

function findNext() {
  const from = area.value?.selectionEnd ?? 0
  const next = matches.value.find(({ start }) => start >= from) ?? matches.value[0]
  if (!next) return
  select(next)
  isStepping = true
}

/** Types the text like a person would. */
function type(value: string) {
  if (value) document.execCommand('insertText', false, value)
  else document.execCommand('delete')
}

function apply(change: TextChange | null) {
  const element = area.value
  if (!element || !change) return
  element.setRangeText(change.text, change.start, change.end)
  text.value = element.value
  select({ start: change.caret, end: change.caret })
  emit('change')
}

function onInput(event: Event) {
  // While a character is being composed, the text is not final yet.
  if ((event as InputEvent).isComposing || !area.value) return
  isStepping = false
  history.typed(area.value.value, area.value.selectionEnd)
  emit('change')
}

function undo() {
  if (!props.saving) apply(history.undo())
}

function redo() {
  if (!props.saving) apply(history.redo())
}

function stepWithEnter(event: KeyboardEvent) {
  if (!isStepping || event.key === 'Shift') return
  if (event.key !== 'Enter') {
    isStepping = false
    return
  }
  event.preventDefault()
  findNext()
}

function onKeydown(event: KeyboardEvent) {
  stepWithEnter(event)
  const isUndo = isShortcut(event, 'z')
  if (event.isComposing || !(isUndo || isShortcut(event, 'y'))) return
  event.preventDefault()
  if (isUndo && !event.shiftKey) undo()
  else redo()
}

/** Undo and redo from the menu of the browser. */
function onBeforeInput(event: InputEvent) {
  if (event.inputType !== 'historyUndo' && event.inputType !== 'historyRedo') return
  event.preventDefault()
  if (event.inputType === 'historyUndo') undo()
  else redo()
}

async function replaceOne() {
  const current = matches.value.find(isSelected)
  if (current) {
    area.value?.focus()
    type(replacement.value)
    await nextTick()
  }
  findNext()
}

function replaceAll() {
  if (!matches.value.length) return
  const caret = area.value?.selectionStart ?? 0
  let newCaret = caret
  let result = ''
  let position = 0
  for (const { start, end } of matches.value) {
    result += text.value.slice(position, start) + replacement.value
    position = end
    if (start < caret) newCaret = result.length + Math.max(0, caret - end)
  }
  result += text.value.slice(position)
  apply(history.replace(result, caret, newCaret))
}

function save() {
  if (!props.changed || props.saving) return
  emit('save')
  // Save can't have focus while it is disabled.
  giveFocus(() => findButton.value)
}

function useShortcut(event: KeyboardEvent) {
  if (isShortcut(event, 's')) save()
  else if (isShortcut(event, 'f')) toggleFind()
  else return
  event.preventDefault()
}

defineExpose({ text, makeFile: async () => props.content.encode(text.value, props.name) })
</script>

<template>
  <div class="editor" @keydown="useShortcut">
    <p v-if="content.viewOnly" class="note" :data-print="content.viewOnly === 'large' ? '' : undefined">
      {{ content.viewOnly === 'large' ? t.viewOnly.large(formatSize(TEXT_LIMIT)) : t.viewOnly[content.viewOnly] }}
    </p>

    <form v-if="finding" class="find" @submit.prevent="findNext" @keydown.esc="toggleFind">
      <label>
        {{ t.find }}
        <input ref="findField" v-model="find" class="field" autocomplete="off" spellcheck="false" writingsuggestions="false" />
      </label>
      <label v-if="!content.viewOnly">
        {{ t.replaceWith }}
        <input v-model="replacement" class="field" autocomplete="off" spellcheck="false" writingsuggestions="false" />
      </label>
      <div class="options">
        <label class="case"><input v-model="matchCase" type="checkbox" />{{ t.matchCase }}</label>
        <span role="status">{{ find ? t.matchCount(matches.length) : '' }}</span>
      </div>
      <div class="actions">
        <button class="button" :disabled="!matches.length">{{ t.findNext }}</button>
        <template v-if="!content.viewOnly">
          <button type="button" class="button" :disabled="!matches.length || saving" @click="replaceOne">
            {{ t.replace }}
          </button>
          <button type="button" class="button" :disabled="!matches.length || saving" @click="replaceAll">
            {{ t.replaceAll }}
          </button>
        </template>
      </div>
    </form>

    <textarea
      ref="area"
      data-print
      v-model="text"
      :aria-label="t.contentsOf(name)"
      :readonly="!!content.viewOnly || saving"
      translate="no"
      spellcheck="false"
      autocomplete="off"
      writingsuggestions="false"
      @input="onInput"
      @beforeinput="onBeforeInput"
      @keydown="onKeydown"
      @pointerdown="isStepping = false"
    ></textarea>

    <footer>
      <button ref="findButton" type="button" class="button" :aria-pressed="finding" @click="toggleFind">
        <Search aria-hidden="true" />{{ t.findAndReplace }}
      </button>
      <template v-if="!content.viewOnly">
        <span role="status">{{ changed ? t.notSaved : '' }}</span>
        <button type="button" class="button primary" :disabled="!changed || saving" @click="save">
          <Save aria-hidden="true" />{{ t.save }}
        </button>
      </template>
    </footer>
  </div>
</template>

<style scoped>
.editor {
  display: flex;
  flex: 1 0 auto;
  flex-direction: column;
}

.note {
  padding: 0 1rem 0.75rem;
  color: var(--muted);
}

.find {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
  gap: 0.5rem;
  padding: 0 1rem 0.75rem;
}

.options,
.actions {
  display: flex;
  flex-wrap: wrap;
  grid-column: 1 / -1;
  gap: 0.5rem 1rem;
}

.actions {
  gap: 0.5rem;
}

.options span {
  color: var(--muted);
}

.case {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

textarea {
  flex: 1 0 12rem;
  width: 100%;
  padding: 0.75rem 1rem;
  border: 0;
  border-block: 1px solid var(--line);
  background: var(--surface);
  font: 0.875rem/1.5 'Cascadia Mono', Consolas, ui-monospace, monospace;
  resize: none;
}

textarea:focus-visible {
  outline-offset: -2px;
}

footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 0.75rem;
  padding: 0.625rem 1rem;
  color: var(--muted);
}

footer .button:not(.primary) {
  color: var(--text);
}

footer span {
  margin-inline-start: auto;
}
</style>
