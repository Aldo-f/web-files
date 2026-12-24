<script setup lang="ts">
import { Save } from '@lucide/vue'
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { mayBreakSignature } from '@/composables/useSignatureQuestion'
import { t } from '@/i18n'
import { explainError, explainSaveError } from '@/lib/operations'
import { openForm, type PdfForm } from '@/lib/pdfForm'
import PdfFormPage from './PdfFormPage.vue'
import UnsavedText from './UnsavedText.vue'

const props = defineProps<{ file: File; signed: boolean; saving: boolean }>()
const emit = defineEmits<{ change: [changed: boolean]; save: [] }>()

const form = shallowRef<PdfForm | null>(null)
const changed = ref(false)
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

async function makeFile(): Promise<File | null> {
  if (props.signed && !(await mayBreakSignature())) return null
  problem.value = null
  try {
    return await form.value!.save(props.file.name)
  } catch (error) {
    problem.value = () => explainSaveError(error)
    return null
  }
}

defineExpose({ makeFile })
</script>

<template>
  <div class="form">
    <p v-if="problem" class="problem" role="alert">{{ problem() }}</p>
    <p v-else-if="!form" class="help" role="status">{{ t.loadingPreview }}</p>
    <template v-if="form">
      <p v-if="form.hasScripts" class="help">{{ t.formScripts }}</p>
      <div class="pages" @input="markChanged">
        <PdfFormPage v-for="index in form.count" :key="index" :form="form" :index="index - 1" />
      </div>
      <footer>
        <span class="saving">
          <UnsavedText :shown="changed" />
          <button type="button" class="button primary" :disabled="!changed || saving" @click="emit('save')">
            <Save aria-hidden="true" />{{ saving ? t.saving : t.save }}
          </button>
        </span>
      </footer>
    </template>
  </div>
</template>

<style scoped>
.form {
  display: flex;
  flex: 1 0 auto;
  flex-direction: column;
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
  flex: 1 0 12rem;
  flex-direction: column;
  gap: 1rem;
  padding: 0.25rem 1rem 1rem;
  overflow: auto;
}

footer {
  display: flex;
  padding: 0.625rem 1rem;
  border-block-start: 1px solid var(--line);
}

.saving {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  margin-inline-start: auto;
}
</style>
