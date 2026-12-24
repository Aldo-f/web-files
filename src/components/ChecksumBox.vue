<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { locale, t } from '@/i18n'
import { checksum, ChecksumError, parseChecksums, type Algorithm } from '@/lib/checksum'
import type { FileEntry } from '@/lib/folders'
import { explainError } from '@/lib/operations'

const props = defineProps<{ entry: FileEntry }>()

const expected = ref('')
const algorithm = ref<Algorithm>('SHA-256')
const result = ref('')
const busy = ref(false)
const progress = ref(0)
const percentage = computed(() =>
  // Rounded down, because 100% means that it is done.
  (Math.floor(progress.value * 100) / 100).toLocaleString(locale.value, { style: 'percent' }),
)
const problem = ref<string | null>(null)
let controller = new AbortController()

const wanted = computed(() => parseChecksums(expected.value, props.entry.name))
/** The algorithm of the pasted checksum, because different algorithms never give the same value. */
const needed = computed<Algorithm>(() => wanted.value?.algorithm ?? 'SHA-256')
const isUnknown = computed(() => !!expected.value.trim() && !wanted.value)
/** Null when there is nothing to compare yet. */
const matches = computed(() =>
  wanted.value && result.value && wanted.value.algorithm === algorithm.value
    ? wanted.value.values.includes(result.value)
    : null,
)

function explain(error: unknown, used: Algorithm): string {
  if (!(error instanceof ChecksumError)) return explainError(error)
  return error.reason === 'large' ? t.value.checksumTooLarge : t.value.checksumNotPossible(used)
}

async function calculate(next: Algorithm) {
  controller.abort()
  controller = new AbortController()
  const { signal } = controller
  algorithm.value = next
  result.value = ''
  problem.value = null
  progress.value = 0
  busy.value = true
  try {
    const value = await checksum(props.entry, next, {
      signal,
      onProgress: (part) => {
        if (!signal.aborted) progress.value = part
      },
    })
    if (!signal.aborted) result.value = value
  } catch (error) {
    if (!signal.aborted) problem.value = explain(error, next)
  } finally {
    if (!signal.aborted) busy.value = false
  }
}

function stop() {
  controller.abort()
  busy.value = false
}

watch(wanted, (next) => {
  if (next && (next.algorithm !== algorithm.value || (!result.value && !busy.value))) {
    calculate(next.algorithm)
  }
})
// The file changed, so the old result no longer counts. A pasted checksum is compared again.
watch(
  () => props.entry,
  () => {
    stop()
    result.value = ''
    problem.value = null
    if (wanted.value) calculate(needed.value)
  },
)
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <details>
    <summary>{{ t.checksum }}</summary>
    <div class="content">
      <p id="checksum-help">{{ t.checksumHelp }}</p>
      <label>
        {{ t.expectedChecksum }}
        <!-- An input would remove the line breaks of a list. -->
        <textarea
          v-model="expected"
          class="field"
          :aria-invalid="isUnknown"
          aria-describedby="checksum-help checksum-status"
          rows="2"
          autocomplete="off"
          spellcheck="false"
        ></textarea>
      </label>
      <p id="checksum-status" role="status">
        <template v-if="problem">{{ problem }}</template>
        <template v-else-if="isUnknown">{{ t.checksumUnknown }}</template>
        <template v-else-if="matches === false && !wanted?.isForThisFile">{{ t.checksumSeveral }}</template>
        <strong v-else-if="matches !== null" :class="{ wrong: !matches }">
          {{ matches ? t.checksumMatches : t.checksumDiffers }}
        </strong>
      </p>
      <!-- One button that stays, because a button that disappears takes keyboard focus with it. -->
      <div class="progress">
        <span v-if="busy" aria-hidden="true">{{ t.calculating }} {{ percentage }}</span>
        <button type="button" class="button" @click="busy ? stop() : calculate(needed)">
          {{ busy ? t.stop : t.calculate(needed) }}
        </button>
      </div>
      <div aria-live="polite">
        <span v-if="busy" class="visually-hidden">{{ t.calculating }}</span>
        <p v-if="result" class="result">
          {{ algorithm }}
          <code>{{ result }}</code>
        </p>
      </div>
    </div>
  </details>
</template>

<style scoped>
details {
  padding: 0.5rem 1rem;
  border-block-start: 1px solid var(--line);
}

summary {
  min-height: 1.5rem;
  color: var(--muted);
  cursor: pointer;
}

summary:hover {
  color: var(--text);
}

.content {
  display: grid;
  justify-items: start;
  gap: 0.625rem;
  padding-block: 0.625rem 0.25rem;
}

label {
  width: 100%;
}

textarea {
  display: block;
  resize: vertical;
}

code {
  display: block;
  font: 0.8125rem/1.5 'Cascadia Mono', Consolas, ui-monospace, monospace;
  overflow-wrap: anywhere;
}

strong {
  font-weight: 600;
  color: var(--accent);
}

.progress {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  font-variant-numeric: tabular-nums;
}

.wrong {
  color: var(--danger);
}
</style>
