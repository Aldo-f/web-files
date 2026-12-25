<script setup lang="ts">
import { ArrowRight } from '@lucide/vue'
import { computed, onMounted, ref, shallowRef, useTemplateRef } from 'vue'
import { useFiles } from '@/composables/useFiles'
import { t } from '@/i18n'
import type { Entry } from '@/lib/folders'
import { newNamesFor, problemsWith, type NameChange, type NewName } from '@/lib/renameSeveral'
import FileName from './FileName'

/** The numbers follow the order of `items`. */
const props = defineProps<{ items: Entry[] }>()
const emit = defineEmits<{ rename: [changes: NewName[]]; close: [] }>()

const { here } = useFiles()
const dialog = useTemplateRef('dialog')

const LAST_START = 999_999
const way = ref<NameChange['way']>('number')
const name = ref('')
const start = ref<number | ''>(1)
const find = ref('')
const replacement = ref('')
/** Names in this folder that stay as they are. */
const others = shallowRef<string[] | null>(null)

const isStartGood = computed(() => Number.isInteger(start.value) && +start.value >= 0 && +start.value <= LAST_START)
const change = computed<NameChange>(() =>
  way.value === 'number'
    ? { way: 'number', name: name.value, start: isStartGood.value ? +start.value : 0 }
    : { way: 'replace', find: find.value, replacement: replacement.value },
)
const names = computed(() => newNamesFor(props.items, change.value))
const isReady = computed(() => (way.value === 'number' ? !!name.value.trim() && isStartGood.value : !!find.value))
/** Before anything is typed, nothing is wrong yet. */
const problems = computed(() =>
  isReady.value && here.value ? problemsWith(props.items, names.value, here.value, others.value ?? []) : [],
)
const problemCount = computed(() => problems.value.filter(Boolean).length)
const changes = computed(() =>
  isReady.value
    ? props.items.map((entry, index) => ({ entry, name: names.value[index]! })).filter((item) => item.name !== item.entry.name)
    : [],
)
const canRename = computed(() => !!others.value && !problemCount.value && changes.value.length > 0)
const status = computed(() => {
  if (!isReady.value) return ''
  return problemCount.value ? t.value.namesWithProblem(problemCount.value) : t.value.namesToChange(changes.value.length)
})

function submit() {
  if (!canRename.value) return
  emit('rename', changes.value)
  dialog.value?.close()
}

onMounted(async () => {
  dialog.value?.showModal()
  const chosen = new Set(props.items.map((item) => item.name))
  const all = (await here.value?.names().catch(() => null)) ?? props.items.map((item) => item.name)
  others.value = all.filter((item) => !chosen.has(item))
})
</script>

<template>
  <dialog ref="dialog" aria-labelledby="bulk-rename-title" @close="emit('close')">
    <form novalidate @submit.prevent="submit">
      <h2 id="bulk-rename-title">{{ t.renameTitle(t.items(items.length)) }}</h2>

      <fieldset>
        <legend class="visually-hidden">{{ t.renameWay }}</legend>
        <label class="way"><input v-model="way" type="radio" name="way" value="number" />{{ t.nameAndNumber }}</label>
        <label class="way"><input v-model="way" type="radio" name="way" value="replace" />{{ t.replaceText }}</label>
      </fieldset>

      <div v-if="way === 'number'" class="fields">
        <label>
          {{ t.name }}
          <input v-model="name" class="field" autofocus autocomplete="off" spellcheck="false" writingsuggestions="false" />
        </label>
        <label class="start">
          {{ t.startAt }}
          <input
            v-model="start"
            class="field"
            type="number"
            min="0"
            :max="LAST_START"
            step="1"
            :aria-invalid="!isStartGood"
            aria-describedby="bulk-rename-start"
          />
        </label>
      </div>
      <div v-else class="fields">
        <label>
          {{ t.find }}
          <input v-model="find" class="field" autocomplete="off" spellcheck="false" writingsuggestions="false" />
        </label>
        <label>
          {{ t.replaceWith }}
          <input v-model="replacement" class="field" autocomplete="off" spellcheck="false" writingsuggestions="false" />
        </label>
      </div>
      <p id="bulk-rename-start" class="problem" role="alert">{{ way === 'number' && !isStartGood ? t.startProblem(LAST_START) : '' }}</p>

      <h3 id="bulk-rename-preview">{{ t.newNames }}</h3>
      <!-- Can be focused, so the arrow keys scroll through it. -->
      <ol class="preview" tabindex="0" aria-labelledby="bulk-rename-preview">
        <li v-for="(item, index) in items" :key="item.name" :class="{ wrong: problems[index] }">
          <span class="old"><FileName :name="item.name" /></span>
          <template v-if="isReady">
            <ArrowRight aria-hidden="true" />
            <span class="visually-hidden">{{ t.becomes }}</span>
            <span class="new">
              <FileName :name="names[index]!" />
              <small v-if="problems[index]">{{ problems[index] }}</small>
            </span>
          </template>
        </li>
      </ol>
      <p class="status" role="status">{{ status }}</p>

      <div class="dialog-actions">
        <button type="button" class="button" @click="dialog?.close()">{{ t.cancel }}</button>
        <button class="button primary" :disabled="!canRename">{{ t.rename }}</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
dialog {
  width: min(38rem, calc(100vw - 2rem));
}

fieldset {
  display: flex;
  flex-wrap: wrap;
  gap: 0 1.25rem;
  margin: 0.5rem 0;
  padding: 0;
  border: 0;
}

.way {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 2.25rem;
}

.way input {
  width: 1.125rem;
  height: 1.125rem;
  margin: 0;
  accent-color: var(--accent);
}

.fields {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
}

.fields label {
  flex: 1 1 12rem;
}

.fields .start {
  flex: 0 1 7rem;
}

.fields .field {
  display: block;
  width: 100%;
  margin-top: 0.25rem;
}

.problem {
  min-height: 1.45em;
  margin-top: 0.25rem;
  color: var(--danger);
}

h3 {
  font-size: 1rem;
}

.preview {
  height: 14rem;
  margin: 0.25rem 0 0;
  padding: 0.25rem 0;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  list-style: none;
  overflow: auto;
}

li {
  display: grid;
  grid-template-columns: 1fr 1rem 1fr;
  gap: 0.5rem;
  align-items: start;
  padding: 0.25rem 0.625rem;
}

li svg {
  width: 1rem;
  height: 1.45em;
  color: var(--muted);
}

.old {
  color: var(--muted);
}

.wrong .new {
  color: var(--danger);
}

.new small {
  display: block;
}

.status {
  min-height: 1.45em;
  margin-top: 0.5rem;
}
</style>
