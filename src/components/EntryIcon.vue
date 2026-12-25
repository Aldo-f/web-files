<script setup lang="ts">
import {
  File as FileIcon, FileArchive, FileImage, FileMusic, FileSpreadsheet, FileText, FileVideo, Folder, Mail,
} from '@lucide/vue'
import { computed } from 'vue'
import { isArchive } from '@/lib/archives'
import type { Entry } from '@/lib/folders'
import { previewType } from '@/lib/preview'

const ICONS = {
  image: FileImage, video: FileVideo, audio: FileMusic, pdf: FileText, text: FileText,
  document: FileText, sheet: FileSpreadsheet, mail: Mail,
}

const props = defineProps<{ entry: Entry }>()

/** Folders and archives can be opened to go inside, so they stand out. */
const opensInside = computed(() => props.entry.kind === 'directory' || isArchive(props.entry))
const icon = computed(() => {
  if (props.entry.kind === 'directory') return Folder
  if (isArchive(props.entry)) return FileArchive
  const type = previewType(props.entry.name)
  return type ? ICONS[type.kind] : FileIcon
})
</script>

<template>
  <component :is="icon" :class="{ strong: opensInside }" aria-hidden="true" />
</template>

<style scoped>
svg {
  flex: none;
  width: 1.25rem;
  color: var(--muted);
}

.strong {
  color: var(--accent);
}
</style>
