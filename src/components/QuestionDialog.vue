<script setup lang="ts">
import { nextTick, ref, useTemplateRef, watch } from 'vue'
import { useDialogs } from '@/composables/useDialogs'
import { t } from '@/i18n'
import { splitName } from '@/lib/names'

const { question } = useDialogs()
const dialog = useTemplateRef('dialog')
const field = useTemplateRef('field')
const value = ref('')
const problem = ref<string | null>(null)
const checking = ref(false)

watch(question, async (asked) => {
  problem.value = null
  checking.value = false
  if (!asked) {
    dialog.value?.close()
    return
  }
  value.value = asked.input?.value ?? ''
  await nextTick()
  if (!dialog.value?.open) dialog.value?.showModal()
  // Select the name without its extension, like a file manager does.
  field.value?.setSelectionRange(0, splitName(value.value).base.length)
})

async function submit() {
  const asked = question.value
  if (!asked || checking.value) return
  checking.value = true
  problem.value = (await asked.input?.check?.(value.value)) ?? null
  checking.value = false
  if (question.value !== asked) return
  if (problem.value) field.value?.focus()
  else asked.answer(value.value)
}
</script>

<template>
  <dialog ref="dialog" aria-labelledby="question-title" @cancel.prevent="question?.answer(null)">
    <form v-if="question" @submit.prevent="submit">
      <h2 id="question-title">{{ question.title }}</h2>
      <p v-if="question.body" class="body">{{ question.body }}</p>
      <ul v-if="question.list?.length" class="details">
        <li v-for="item in question.list" :key="item.name">
          <strong>{{ item.name }}</strong>
          {{ item.text }}
        </li>
        <li v-if="(question.more ?? 0) > 0">{{ t.andMore(question.more!) }}</li>
      </ul>
      <div v-if="question.input" class="input">
        <label for="question-field">{{ question.input.label }}</label>
        <input
          id="question-field"
          ref="field"
          v-model="value"
          class="field"
          :type="question.input.type ?? 'text'"
          autocomplete="off"
          autofocus
          spellcheck="false"
          :aria-invalid="!!problem"
          aria-describedby="question-problem"
          @input="problem = null"
        />
        <p id="question-problem" class="problem" role="alert">{{ problem }}</p>
      </div>
      <div class="dialog-actions">
        <button type="button" class="button" @click="question.answer(null)">
          {{ question.cancel ?? t.cancel }}
        </button>
        <button
          v-if="question.alternative"
          type="button"
          class="button"
          :class="{ risky: question.alternative.danger }"
          @click="question.answer(question.alternative.value)"
        >
          {{ question.alternative.label }}
        </button>
        <button
          class="button"
          :class="question.danger ? 'danger' : 'primary'"
          :disabled="checking"
          :autofocus="question.alternative?.danger"
        >
          {{ question.confirm }}
        </button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
.details {
  display: grid;
  gap: 0.5rem;
  max-height: 16rem;
  margin-top: 1rem;
  overflow: auto;
}

.details strong {
  display: block;
  font-weight: 600;
}

.body {
  margin-top: 0.5rem;
  color: var(--muted);
}

.input {
  margin-top: 1rem;
}

/* Outlined, so the filled button beside it stands out. */
.risky {
  border-color: var(--danger);
  color: var(--danger);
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
