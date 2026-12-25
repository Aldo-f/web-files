<script setup lang="ts">
import { computed, ref } from 'vue'
import { t } from '@/i18n'
import type { Sheet, WordPreview } from '@/lib/office'
import { columnLetters, MAX_COLUMNS, MAX_ROWS } from '@/lib/sheetCells'

/** The html of `word` is already cleaned by `readDocument`. `exact` is for values that are shown as they are. */
const props = defineProps<{ word?: WordPreview; sheets?: Sheet[]; exact?: boolean }>()
const index = ref(0)
const sheet = computed(() => props.sheets?.[index.value])
</script>

<template>
  <p v-if="!exact" class="note">{{ word?.hasSlides ? t.slidesNote : word ? t.documentNote : t.officeNote }}</p>
  <p v-if="word?.isIncomplete" class="note" data-print>{{ t.documentIncomplete }}</p>
  <div v-if="sheets && sheets.length > 1" class="sheets" role="group" :aria-label="t.sheets">
    <button
      v-for="({ name, isHidden }, position) in sheets"
      :key="position"
      type="button"
      class="button"
      :aria-pressed="position === index"
      @click="index = position"
    >
      <span translate="no">{{ isHidden ? t.hiddenSheet(name) : name }}</span>
    </button>
  </div>
  <p v-if="sheet?.cut" class="note" data-print>{{ t.sheetCut(MAX_ROWS, MAX_COLUMNS) }}</p>

  <!-- Focusable, so it can be scrolled with the keyboard. -->
  <div class="page" tabindex="0">
    <table v-if="sheet?.rows.length" class="sheet" data-print translate="no" :aria-label="sheet.name">
      <thead>
        <tr>
          <td></td>
          <th v-for="column in sheet.rows[0]!.length" :key="column" scope="col">{{ columnLetters(column) }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(row, number) in sheet.rows" :key="number">
          <th scope="row">{{ number + 1 }}</th>
          <td v-for="(value, position) in row" :key="position">{{ value }}</td>
        </tr>
      </tbody>
    </table>
    <p v-else-if="sheet" class="empty" data-print>{{ sheet.isChart ? t.chartSheet : t.emptySheet }}</p>
    <!-- eslint-disable-next-line vue/no-v-html -->
    <div v-else class="document" data-print translate="no" v-html="word?.html"></div>
  </div>
</template>

<style scoped>
.note {
  padding: 0 1rem 0.75rem;
  color: var(--muted);
}

.sheets {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  padding: 0 1rem 0.75rem;
}

.sheets [aria-pressed='true'] {
  background: var(--selected);
}

.page {
  flex: 1 0 12rem;
  border-block: 1px solid var(--line);
  background: var(--surface);
  overflow: auto;
}

.page:focus-visible {
  outline-offset: -2px;
}

.empty {
  padding: 1rem;
  color: var(--muted);
}

.sheet {
  /* Collapsed borders don't stay with a header that sticks. */
  border-collapse: separate;
  border-spacing: 0;
  /* Otherwise many columns make each other as narrow as their longest word. */
  width: max-content;
  font-variant-numeric: tabular-nums;
}

.sheet th,
.sheet td {
  max-width: 20rem;
  padding: 0.25rem 0.5rem;
  border: solid var(--line);
  border-width: 0 1px 1px 0;
  overflow-wrap: break-word;
  vertical-align: top;
  /* Keeps the line breaks in a cell. */
  white-space: pre-wrap;
}

.sheet :is(th, thead td) {
  position: sticky;
  background: var(--panel);
  font-weight: 400;
  color: var(--muted);
}

.sheet thead :is(th, td) {
  z-index: 1;
  top: 0;
}

.sheet thead td,
.sheet tbody th {
  inset-inline-start: 0;
}

.sheet thead td {
  z-index: 2;
}

.document {
  max-width: 70ch;
  padding: 1rem;
  overflow-wrap: anywhere;
}

.document :deep(:is(p, ul, ol, table, h1, h2, h3, h4, h5, h6)) {
  margin-block: 0 0.75rem;
}

.document :deep(:is(h1, h2, h3, h4, h5, h6)) {
  margin-top: 1.25rem;
  line-height: 1.3;
}

.document :deep(:is(ul, ol)) {
  padding-inline-start: 1.5rem;
  list-style: revert;
}

/* The numbers are in the text, because they don't always count 1, 2, 3. */
.document :deep(ol) {
  list-style: none;
}

.document :deep(table) {
  border-collapse: collapse;
}

.document :deep(:is(td, th)) {
  padding: 0.25rem 0.5rem;
  border: 1px solid var(--line);
}

.document :deep(img) {
  max-width: 100%;
  height: auto;
  background: var(--transparent);
}
</style>
