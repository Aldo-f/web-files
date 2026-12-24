<script setup lang="ts">
import { computed } from 'vue'
import { useFiles } from '@/composables/useFiles'
import { t } from '@/i18n'
import { explainError } from '@/lib/operations'

const emit = defineEmits<{ remove: [] }>()

const { listProblem, retry, allowAccess, chooseAgain } = useFiles()

const title = computed(() => {
  const { kind, name } = listProblem.value!
  if (kind === 'permission') return t.value.needsPermission(name)
  return kind === 'missing' ? t.value.cantFind(name) : t.value.cantOpen(name, '').trim()
})
const help = computed(() => {
  const { kind, cause } = listProblem.value!
  if (kind === 'permission') return ''
  return kind === 'missing' ? t.value.cantFindHelp : explainError(cause)
})
</script>

<template>
  <div v-if="listProblem" class="problem">
    <div role="alert">
      <h2>{{ title }}</h2>
      <p v-if="help">{{ help }}</p>
    </div>
    <div class="buttons">
      <button v-if="listProblem.kind === 'permission'" type="button" class="button primary" @click="allowAccess">
        {{ t.allowAccess }}
      </button>
      <button v-else type="button" class="button primary" @click="retry">{{ t.tryAgain }}</button>
      <template v-if="listProblem.isWholeLocation">
        <button v-if="listProblem.kind === 'missing'" type="button" class="button" @click="chooseAgain">
          {{ t.chooseFolderAgain }}
        </button>
        <button type="button" class="button" @click="emit('remove')">{{ t.removeFromListShort }}</button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.problem {
  max-width: 34rem;
  margin: auto;
  padding: 2rem 1rem;
}

h2 {
  font-size: 1.375rem;
  overflow-wrap: anywhere;
}

p {
  color: var(--muted);
}

.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-top: 1.25rem;
}
</style>
