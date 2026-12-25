<script setup lang="ts">
import { useTemplateRef } from 'vue'

const props = defineProps<{ folder?: boolean; disabled?: boolean; accept?: string }>()
const emit = defineEmits<{ pick: [files: File[]] }>()
const input = useTemplateRef('input')

function picked() {
  const files = [...(input.value?.files ?? [])]
  // Clear it, so picking the same file again is noticed.
  input.value!.value = ''
  // An empty folder is worth a message.
  if (files.length || props.folder) emit('pick', files)
}
</script>

<template>
  <button type="button" class="button" :disabled="disabled" @click="input?.click()"><slot /></button>
  <input ref="input" type="file" hidden multiple :accept="accept" :webkitdirectory="folder" @change="picked" />
</template>
