<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { t } from '@/i18n'
import { checksum, parseChecksum, type Algorithm } from '@/lib/checksum'
import type { FileEntry } from '@/lib/folders'
import { explainError } from '@/lib/operations'

const props = defineProps<{ entry: FileEntry }>()

const expected = ref('')
const algorithm = ref<Algorithm>('SHA-256')
const result = ref('')
const busy = ref(false)
const problem = ref<string | null>(null)
let controller = new AbortController()

const wanted = computed(() => parseChecksum(expected.value))
const matches = computed(() => wanted.value?.value === result.value)

async function calculate(next: Algorithm) {
  controller.abort()
  controller = new AbortController()
  const { signal } = controller
  algorithm.value = next
  result.value = ''
  problem.value = null
  busy.value = true
  try {
    const value = await checksum(props.entry, next, signal)
    if (!signal.aborted) result.value = value
  } catch (error) {
    if (!signal.aborted) problem.value = explainError(error)
  } finally {
    if (!signal.aborted) busy.value = false
  }
}

watch(wanted, (next) => {
  if (next && (next.algorithm !== algorithm.value || (!result.value && !busy.value))) {
    calculate(next.algorithm)
  }
})
// The file changed, so the old result no longer counts.
watch(
  () => props.entry,
  () => {
    controller.abort()
    busy.value = false
    result.value = ''
  },
)
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <details>
    <summary>{{ t.checksum }}</summary>
    <div class="content">
      <!-- Not disabled, because it would lose keyboard focus. -->
      <button type="button" class="button" :aria-disabled="busy" @click="busy || calculate('SHA-256')">
        {{ t.calculate }}
      </button>
      <label>
        {{ t.expectedChecksum }}
        <input v-model="expected" class="field" autocomplete="off" spellcheck="false" />
      </label>
      <p role="status">
        <template v-if="busy">{{ t.calculating }}</template>
        <span v-if="result">
          {{ algorithm }}
          <code>{{ result }}</code>
        </span>
        <template v-if="problem">{{ problem }}</template>
        <template v-else-if="expected.trim() && !wanted">{{ t.checksumUnknown }}</template>
        <strong v-else-if="wanted && result" :class="{ wrong: !matches }">
          {{ matches ? t.checksumMatches : t.checksumDiffers }}
        </strong>
      </p>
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

.button[aria-disabled='true'] {
  cursor: default;
  opacity: 0.5;
}

label {
  width: 100%;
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

.wrong {
  color: var(--danger);
}
</style>
