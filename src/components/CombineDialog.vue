<script setup lang="ts">
import { ArrowDown, ArrowUp } from '@lucide/vue'
import { computed, nextTick, onMounted, ref, shallowRef, useTemplateRef } from 'vue'
import { useAnnouncement } from '@/composables/useAnnouncement'
import { useFiles } from '@/composables/useFiles'
import { t } from '@/i18n'
import type { FileEntry } from '@/lib/folders'
import { NameSet, splitName } from '@/lib/names'
import { isPdf, type PageSize } from '@/lib/pdf'
import FileName from './FileName'

const props = defineProps<{ items: FileEntry[]; title: string }>()
const emit = defineEmits<{ combine: [items: FileEntry[], name: string, pageSize: PageSize]; close: [] }>()

const { here, newPdfProblem } = useFiles()
const { announcement, announce } = useAnnouncement()
const dialog = useTemplateRef('dialog')
const list = useTemplateRef('list')
const order = shallowRef(
  props.items.toSorted((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),
)
const pdfs = computed(() => props.items.filter(({ name }) => isPdf(name)).length)
const pageSize = ref<PageSize>('a4')
const name = ref('')
const taken = shallowRef(new NameSet())
const problem = ref<string | null>(null)

async function move(index: number, step: 1 | -1) {
  const next = [...order.value]
  next.splice(index + step, 0, ...next.splice(index, 1))
  order.value = next
  announce(t.value.fileMoved(next[index + step]!.name, index + step + 1, next.length))
  await nextTick()
  // Keep the focus on the moved file. At either end only the other button still works.
  const buttons = list.value?.children[index + step]?.querySelectorAll('button')
  const [up, down] = buttons ?? []
  const wanted = step < 0 ? up : down
  ;(wanted?.disabled ? (step < 0 ? down : up) : wanted)?.focus()
}

function submit() {
  problem.value = newPdfProblem(name.value, taken.value)
  if (problem.value) return
  emit('combine', order.value, name.value, pageSize.value)
  dialog.value?.close()
}

onMounted(async () => {
  dialog.value?.showModal()
  const names = (await here.value?.names().catch(() => [])) ?? []
  const nameSet = () => here.value?.nameSet(names) ?? new NameSet(names)
  taken.value = nameSet()
  const base = props.items.length === 1 ? splitName(props.items[0]!.name).base : t.value.combinedName
  name.value = nameSet().claim(`${base}.pdf`)
})
</script>

<template>
  <dialog ref="dialog" aria-labelledby="combine-title" aria-describedby="combine-help" @close="emit('close')">
    <form @submit.prevent="submit">
      <h2 id="combine-title">{{ title }}</h2>
      <div id="combine-help">
        <p v-if="order.length > 1" class="help">{{ t.combineHelp }}</p>
        <p v-if="pdfs" class="help">{{ pdfs > 1 ? t.combineLossSeveral : t.combineLoss }}</p>
      </div>
      <ol ref="list">
        <li v-for="(item, index) in order" :key="item.name">
          <span class="number">{{ index + 1 }}</span>
          <span class="name"><FileName :name="item.name" /></span>
          <template v-if="order.length > 1">
            <button type="button" class="icon-button" translate="no" :title="t.moveUp(item.name)" :aria-label="t.moveUp(item.name)" :disabled="!index" @click="move(index, -1)">
              <ArrowUp aria-hidden="true" />
            </button>
            <button type="button" class="icon-button" translate="no" :title="t.moveDown(item.name)" :aria-label="t.moveDown(item.name)" :disabled="index === order.length - 1" @click="move(index, 1)">
              <ArrowDown aria-hidden="true" />
            </button>
          </template>
        </li>
      </ol>
      <p class="visually-hidden" role="status">{{ announcement }}</p>
      <template v-if="pdfs < items.length">
        <label for="page-size">{{ t.pictureSize }}</label>
        <select id="page-size" v-model="pageSize" class="field" aria-describedby="page-size-help">
          <option value="a4">A4</option>
          <option value="image">{{ t.pictureSizeSame }}</option>
        </select>
        <p id="page-size-help" class="help size-help">{{ t.pictureSizeHelp }}</p>
      </template>
      <label for="combine-name">{{ t.name }}</label>
      <input
        id="combine-name"
        v-model="name"
        class="field"
        autocomplete="off"
        spellcheck="false"
        writingsuggestions="false"
        :aria-invalid="!!problem"
        aria-describedby="combine-problem"
        @input="problem = null"
      />
      <p id="combine-problem" class="problem" role="alert">{{ problem }}</p>
      <div class="dialog-actions">
        <button type="button" class="button" @click="dialog?.close()">{{ t.cancel }}</button>
        <button class="button primary">{{ title }}</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
.help {
  margin-top: 0.5rem;
  color: var(--muted);
}

.size-help {
  margin-block: 0.25rem 0.75rem;
}

ol {
  max-height: 16rem;
  margin-block: 0.75rem;
  padding: 0.25rem;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  overflow: auto;
}

li {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  min-height: 2.25rem;
  padding-inline-start: 0.5rem;
}

.number {
  min-width: 1.75rem;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.name {
  flex: 1;
  min-width: 0;
}

label {
  display: block;
  margin-bottom: 0.25rem;
}

.problem {
  min-height: 1.45em;
  margin-top: 0.25rem;
  color: var(--danger);
}
</style>
