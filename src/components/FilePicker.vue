<script setup lang="ts">
import { useTemplateRef } from 'vue'

defineProps<{ folder?: boolean }>()
const emit = defineEmits<{ pick: [files: File[]] }>()
const input = useTemplateRef('input')

function picked() {
  const files = [...(input.value?.files ?? [])]
  // Clear it, so picking the same file again is noticed.
  input.value!.value = ''
  if (files.length) emit('pick', files)
}
</script>

<template>
  <button type="button" class="button" @click="input?.click()"><slot /></button>
  <input ref="input" type="file" hidden multiple :webkitdirectory="folder" @change="picked" />
</template>
