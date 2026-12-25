<script setup lang="ts">
import { TriangleAlert } from '@lucide/vue'
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { useDialogs } from '@/composables/useDialogs'
import { locale, t } from '@/i18n'
import { splitName } from '@/lib/names'
import FileName from './FileName'
import PasswordField from './PasswordField.vue'
import ZipOptions from './ZipOptions.vue'

const { question } = useDialogs()
const dialog = useTemplateRef('dialog')
const textField = useTemplateRef('textField')
const passwordField = useTemplateRef('passwordField')
const field = computed(() => passwordField.value?.input ?? textField.value)
const value = ref('')
const problem = ref<string | null>(null)
const checking = ref(false)
/** Only after a moment, because most checks are done right away. */
const showsChecking = ref(false)
const checkedPart = ref<number | null>(null)
const SHOW_CHECKING_AFTER = 500
let check = new AbortController()

/** What a screen reader reads after the title. It would read a long list without a pause, so not that one. */
const MAX_READ_ITEMS = 5
const description = computed(() => {
  const { body, list = [], more = 0 } = question.value ?? {}
  const hasShortList = list.length > 0 && list.length + more <= MAX_READ_ITEMS
  return [body && 'question-body', hasShortList && 'question-list'].filter(Boolean).join(' ') || undefined
})

const isPassword = computed(() => question.value?.input?.type === 'password')
const isShown = ref(false)
const hasCapsLock = ref(false)
const hint = computed(() => [problem.value, hasCapsLock.value && t.value.capsLock].filter(Boolean).join(' '))

const note = computed(() => question.value?.input?.note?.(value.value) ?? null)
/** Only after a pause in typing, because otherwise a screen reader reads every letter of it. */
const readNote = ref('')
const READ_AFTER = 600
watch(note, (now, _, onCleanup) => {
  if (!now) return (readNote.value = '')
  const timer = setTimeout(() => (readNote.value = now.text), READ_AFTER)
  onCleanup(() => clearTimeout(timer))
})

async function useNote() {
  if (!note.value) return
  value.value = note.value.value
  problem.value = null
  await nextTick()
  const end = splitName(value.value).base.length
  textField.value?.focus()
  textField.value?.setSelectionRange(end, end)
}

watch(question, async (asked) => {
  check.abort()
  problem.value = null
  checking.value = false
  showsChecking.value = false
  isShown.value = false
  hasCapsLock.value = false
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

/** The box for a password is ticked without one, or there is no size for the parts. */
const isIncomplete = computed(() => {
  const zip = question.value?.zip
  return !!zip && ((zip.isProtected && !zip.password) || zip.partSize === 0)
})

async function submit() {
  const asked = question.value
  if (!asked || checking.value) return
  checking.value = true
  checkedPart.value = null
  check = new AbortController()
  const { signal } = check
  const timer = setTimeout(() => {
    showsChecking.value = !signal.aborted
  }, SHOW_CHECKING_AFTER)
  const onProgress = (part: number) => {
    if (!signal.aborted) checkedPart.value = part
  }
  const found = (await asked.input?.check?.(value.value, { signal, onProgress })) ?? null
  clearTimeout(timer)
  if (question.value !== asked) return
  checking.value = false
  showsChecking.value = false
  problem.value = found
  if (!problem.value) return asked.answer(value.value)
  field.value?.focus()
  // Behind the dots nobody sees that typing would add to the wrong password.
  if (isPassword.value) field.value?.select()
}
</script>

<template>
  <dialog
    ref="dialog"
    :role="question?.danger ? 'alertdialog' : undefined"
    aria-labelledby="question-title"
    :aria-describedby="description"
    @cancel.prevent="question?.answer(null)"
  >
    <form v-if="question" @submit.prevent="submit">
      <h2 id="question-title" translate="no">{{ question.title }}</h2>
      <p v-if="question.body" id="question-body" class="body" translate="no">{{ question.body }}</p>
      <ul v-if="question.list?.length" id="question-list" class="details">
        <li v-for="item in question.list" :key="item.name">
          <strong><FileName :name="item.name" /></strong>
          {{ item.text }}
        </li>
        <li v-if="(question.more ?? 0) > 0">{{ t.andMore(question.more!) }}</li>
      </ul>
      <div v-if="question.input" class="input">
        <label for="question-field">{{ question.input.label }}</label>
        <PasswordField
          v-if="isPassword"
          id="question-field"
          ref="passwordField"
          v-model="value"
          v-model:shown="isShown"
          v-model:caps-lock="hasCapsLock"
          describedby="question-problem"
          :invalid="!!problem"
          @update:model-value="problem = null"
        />
        <input
          v-else
          id="question-field"
          ref="textField"
          v-model="value"
          class="field"
          type="text"
          autocomplete="off"
          autocapitalize="none"
          autocorrect="off"
          autofocus
          spellcheck="false"
          writingsuggestions="false"
          :aria-invalid="!!problem"
          aria-describedby="question-problem"
          @input="problem = null"
        />
        <p class="checking" role="status">
          <template v-if="showsChecking">
            {{ question.input.checking }}
            <span v-if="checkedPart !== null" aria-hidden="true">
              {{ checkedPart.toLocaleString(locale, { style: 'percent' }) }}
            </span>
          </template>
        </p>
        <p v-show="!showsChecking" id="question-problem" class="problem" role="alert">{{ hint }}</p>
        <div v-if="note" class="note">
          <TriangleAlert aria-hidden="true" />
          <p translate="no">{{ note.text }}</p>
          <button type="button" class="button" translate="no" @click="useNote">{{ note.label }}</button>
        </div>
        <p v-if="question.input.note" class="visually-hidden" role="status" translate="no">{{ readNote }}</p>
      </div>
      <ZipOptions v-if="question.zip" v-model="question.zip" />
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
          :disabled="checking || isIncomplete"
          :autofocus="question.prefersConfirm || question.alternative?.danger"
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

.checking:not(:empty) {
  min-height: 1.45em;
  margin-top: 0.25rem;
  color: var(--muted);
}

.note {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  overflow-wrap: anywhere;
}

.note svg {
  flex: none;
  width: 1.125rem;
  height: 1.125rem;
  color: var(--caution);
}

.note p {
  flex: 1 1 12rem;
}

.problem {
  min-height: 1.45em;
  margin-top: 0.25rem;
  color: var(--danger);
}
</style>
