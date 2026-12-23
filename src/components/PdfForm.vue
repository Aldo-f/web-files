<script setup lang="ts">
import { Save } from '@lucide/vue'
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { mayBreakSignature } from '@/composables/useSignatureQuestion'
import { t } from '@/i18n'
import { explainError } from '@/lib/operations'
import { openForm, type PdfForm } from '@/lib/pdfForm'
import PdfFormPage from './PdfFormPage.vue'

const props = defineProps<{ file: File; signed: boolean; saving: boolean }>()
const emit = defineEmits<{ change: [changed: boolean]; save: [file: File] }>()

const form = shallowRef<PdfForm | null>(null)
const changed = ref(false)
const building = ref(false)
/** A function, so the message follows the language. */
const problem = shallowRef<(() => string) | null>(null)
let active = true

onMounted(async () => {
  try {
    const opened = await openForm(props.file)
    if (!active) return opened.close()
    form.value = opened
  } catch (error) {
    problem.value = () => explainError(error)
  }
})
onBeforeUnmount(() => {
  active = false
  form.value?.close()
})

function markChanged() {
  if (changed.value) return
  changed.value = true
  emit('change', true)
}

async function save() {
  if (props.signed && !(await mayBreakSignature())) return
  building.value = true
  problem.value = null
  try {
    emit('save', await form.value!.save(props.file.name))
  } catch (error) {
    problem.value = () => explainError(error)
  } finally {
    building.value = false
  }
}
</script>

<template>
  <div class="form" :inert="building">
    <p v-if="problem" class="problem" role="alert">{{ problem() }}</p>
    <p v-else-if="!form" class="help" role="status">{{ t.loadingPreview }}</p>
    <template v-if="form">
      <p v-if="form.hasScripts" class="help">{{ t.formScripts }}</p>
      <div class="pages" @input="markChanged">
        <PdfFormPage v-for="index in form.count" :key="index" :form="form" :index="index - 1" />
      </div>
      <footer>
        <button type="button" class="button primary" :disabled="!changed || saving || building" @click="save">
          <Save aria-hidden="true" />{{ t.save }}
        </button>
      </footer>
    </template>
  </div>
</template>

<style scoped>
.form {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.help,
.problem {
  padding: 0 1rem 0.75rem;
}

.help {
  color: var(--muted);
}

.problem {
  color: var(--danger);
}

.pages {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 1rem;
  min-height: 8rem;
  padding: 0.25rem 1rem 1rem;
  overflow: auto;
}

footer {
  display: flex;
  justify-content: flex-end;
  padding: 0.625rem 1rem;
  border-block-start: 1px solid var(--line);
}
</style>
