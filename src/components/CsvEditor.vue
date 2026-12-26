<script setup lang="ts">
import { onBeforeUnmount, ref, shallowRef, useTemplateRef } from 'vue'
import { locale, t } from '@/i18n'
import { readTable, readWholeTable } from '@/lib/csv'
import type { TextContent } from '@/lib/preview'
import { isShortcut } from '@/lib/shortcut'
import OfficePreview from './OfficePreview.vue'
import TextEditor from './TextEditor.vue'

const props = defineProps<{ name: string; file: File; content: TextContent; changed: boolean; saving: boolean }>()
const emit = defineEmits<{ change: []; save: [] }>()

const editor = useTemplateRef('editor')
const isTable = ref(true)
const isLarge = props.content.viewOnly === 'large'
const table = shallowRef(readTable(props.content.text, props.name, !isLarge))
const counting = new AbortController()

if (isLarge) {
  readWholeTable(props.file, props.content.text, props.content.encoding, counting.signal)
    .then((whole) => (table.value = whole))
    // The first rows are already shown, and the text view has the same part.
    .catch(() => {})
}
onBeforeUnmount(() => counting.abort())

function show(asTable: boolean) {
  // Includes what is not saved yet.
  if (asTable && !isLarge && editor.value) table.value = readTable(editor.value.getText(), props.name)
  isTable.value = asTable
}

/** The text editor has its own shortcuts. */
function useShortcut(event: KeyboardEvent) {
  if (!isTable.value || !isShortcut(event, 's')) return
  event.preventDefault()
  if (props.changed && !props.saving) emit('save')
}

defineExpose({ makeFile: async () => editor.value?.makeFile() ?? null })
</script>

<template>
  <div class="csv" @keydown="useShortcut">
    <div class="views">
      <div role="group" :aria-label="t.view">
        <button type="button" class="button" :aria-pressed="isTable" @click="show(true)">{{ t.tableView }}</button>
        <button type="button" class="button" :aria-pressed="!isTable" @click="show(false)">{{ t.textView }}</button>
      </div>
      <template v-if="isTable">
        <span v-if="table.total !== null">{{ t.rowCount(table.total.toLocaleString(locale)) }}</span>
        <span v-if="changed">{{ t.notSaved }}</span>
      </template>
    </div>
    <OfficePreview v-if="isTable" :sheets="[table.sheet]" exact />
    <!-- Hidden and not removed, so it keeps its text and undo history. -->
    <TextEditor
      v-show="!isTable"
      ref="editor"
      :name="name"
      :content="content"
      :changed="changed"
      :saving="saving"
      @change="emit('change')"
      @save="emit('save')"
    />
  </div>
</template>

<style scoped>
.csv {
  display: flex;
  flex: 1 0 auto;
  flex-direction: column;
}

.views {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 1rem;
  padding: 0 1rem 0.75rem;
  color: var(--muted);
}

.views > div {
  display: flex;
  gap: 0.5rem;
}

.views .button {
  color: var(--text);
}

.views [aria-pressed='true'] {
  background: var(--selected);
}
</style>
