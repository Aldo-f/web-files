<script setup lang="ts">
import { X } from '@lucide/vue'
import { computed, onMounted, useTemplateRef, watch } from 'vue'
import { useFolderSizes } from '@/composables/useFolderSizes'
import { locale, t } from '@/i18n'
import { giveFocus } from '@/lib/focus'
import { formatSize } from '@/lib/names'
import { TRASH } from '@/lib/trash'

const isLargest = defineModel<boolean>('largest', { required: true })
const { measured, counting, isStopped, isOutdated, problem, count, stop, forget } = useFolderSizes()

const total = computed(() => {
  const { files, size } = measured.value ?? { files: 0, size: 0 }
  return t.value.sizesTotal(files.toLocaleString(locale.value), formatSize(size))
})
const notes = computed(() => {
  const { skipped = 0, sizes } = measured.value ?? {}
  const deleted = sizes?.get(TRASH)?.size
  return [
    deleted ? t.value.sizesDeleted(formatSize(deleted), TRASH) : '',
    isStopped.value ? t.value.sizesStopped : '',
    skipped ? t.value.sizesSkipped(skipped) : '',
    isOutdated.value ? t.value.sizesOutdated : '',
  ]
    .filter(Boolean)
    .join(' ')
})

// The button that was pressed is replaced by another one.
const strip = useTemplateRef('strip')
const focusFirst = () => giveFocus(() => strip.value?.querySelector('button'))
onMounted(focusFirst)
watch(counting, focusFirst)
</script>

<template>
  <section ref="strip" class="sizes" :aria-label="t.folderSizes">
    <p v-if="problem" role="alert">{{ problem() }}</p>
    <p v-else>
      <span role="status">{{ counting ? t.countingSizes : `${total} ${notes}` }}</span>
      <!-- Changes all the time, so it isn't read out. -->
      <template v-if="counting">: {{ total }}</template>
    </p>
    <button v-if="counting" type="button" class="button" @click="stop">{{ t.stop }}</button>
    <button v-else type="button" class="button" @click="count">{{ t.countAgain }}</button>
    <button type="button" class="button" :aria-pressed="isLargest" @click="isLargest = !isLargest">{{ t.largestFiles }}</button>
    <button type="button" class="icon-button" :title="t.closeSizes" :aria-label="t.closeSizes" @click="forget"><X aria-hidden="true" /></button>
  </section>
</template>

<style scoped>
.sizes {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  padding: 0 1rem 0.75rem;
}

p {
  flex: 1 1 14rem;
  min-width: 0;
  color: var(--muted);
}
</style>
