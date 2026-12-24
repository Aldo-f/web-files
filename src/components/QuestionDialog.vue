<script setup lang="ts">
import { Eye, EyeOff } from '@lucide/vue'
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { useDialogs } from '@/composables/useDialogs'
import { locale, t } from '@/i18n'
import { splitName } from '@/lib/names'
import FileName from './FileName'

const { question } = useDialogs()
const dialog = useTemplateRef('dialog')
const field = useTemplateRef('field')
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
/**
 * Browsers offer to save what is typed in a password field as the login of this site. The next
 * person on a shared PC could read it. So use a normal field that shows dots, when that works.
 */
const canMask = CSS.supports('-webkit-text-security', 'disc')
const isShown = ref(false)
const isHidden = computed(() => isPassword.value && !isShown.value)
const hasCapsLock = ref(false)
const hint = computed(() => [problem.value, hasCapsLock.value && t.value.capsLock].filter(Boolean).join(' '))

function noticeCapsLock(event: KeyboardEvent) {
  // A browser that fills in the field sends a key without this function.
  hasCapsLock.value = isPassword.value && !!event.getModifierState?.('CapsLock')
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
        <div class="typing">
          <input
            id="question-field"
            ref="field"
            v-model="value"
            class="field"
            :class="{ password: isPassword, masked: isHidden }"
            :type="isHidden && !canMask ? 'password' : 'text'"
            autocomplete="off"
            autocapitalize="none"
            autocorrect="off"
            autofocus
            spellcheck="false"
            writingsuggestions="false"
            :aria-invalid="!!problem"
            aria-describedby="question-problem"
            @input="problem = null"
            @keydown="noticeCapsLock"
            @keyup="noticeCapsLock"
          />
          <!-- Pressing it leaves the cursor in the field. -->
          <button
            v-if="isPassword"
            type="button"
            class="icon-button"
            :title="t.showPassword"
            :aria-label="t.showPassword"
            :aria-pressed="isShown"
            @mousedown.prevent
            @click="isShown = !isShown"
          >
            <component :is="isShown ? EyeOff : Eye" aria-hidden="true" />
          </button>
        </div>
        <p class="checking" role="status">
          <template v-if="showsChecking">
            {{ question.input.checking }}
            <span v-if="checkedPart !== null" aria-hidden="true">
              {{ checkedPart.toLocaleString(locale, { style: 'percent' }) }}
            </span>
          </template>
        </p>
        <p v-show="!showsChecking" id="question-problem" class="problem" role="alert">{{ hint }}</p>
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

.typing {
  position: relative;
}

.typing .icon-button {
  position: absolute;
  inset-block: 0;
  inset-inline-end: 0;
}

.password {
  padding-inline-end: 2.5rem;
}

.masked {
  -webkit-text-security: disc;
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

.problem {
  min-height: 1.45em;
  margin-top: 0.25rem;
  color: var(--danger);
}
</style>
