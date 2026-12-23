<script setup lang="ts">
import { ArrowLeft, FilePen, TextCursorInput } from '@lucide/vue'
import { computed, defineAsyncComponent, onMounted, ref, shallowRef, useTemplateRef } from 'vue'
import { useFiles } from '@/composables/useFiles'
import { t } from '@/i18n'
import type { FormInfo } from '@/lib/pdfForm'
import { hasPdfViewer } from '@/lib/pdfViewer'

const PdfEditor = defineAsyncComponent(() => import('./PdfEditor.vue'))
const PdfViewer = defineAsyncComponent(() => import('./PdfViewer.vue'))
const PdfForm = defineAsyncComponent(() => import('./PdfForm.vue'))

const props = defineProps<{ url: string; file: File; saving: boolean }>()
defineEmits<{ change: [changed: boolean]; save: [file: File] }>()
const { mayCloseEditor } = useFiles()

const mode = ref<'view' | 'pages' | 'form'>('view')
const form = shallowRef<FormInfo | null>(null)
const viewer = useTemplateRef('viewer')
const hasViewer = hasPdfViewer()
const help = computed(() => (hasViewer ? t.value.viewerHelp : t.value.noViewerHelp))

onMounted(async () => {
  const { findForm } = await import('@/lib/pdfForm')
  // Without an answer the viewer of the browser can still show it.
  form.value = await findForm(props.file).catch(() => null)
  // Someone who is already busy in the viewer stays there.
  const isUsed = document.activeElement === viewer.value
  if (form.value?.kind === 'fields' && mode.value === 'view' && !isUsed) mode.value = 'form'
})

async function show(next: typeof mode.value) {
  if (await mayCloseEditor()) mode.value = next
}
</script>

<template>
  <div class="bar">
    <button v-if="mode !== 'view'" type="button" class="button" :disabled="saving" @click="show('view')">
      <ArrowLeft aria-hidden="true" />{{ t.backToPreview }}
    </button>
    <button v-if="form?.kind === 'fields' && mode !== 'form'" type="button" class="button" :disabled="saving" @click="show('form')">
      <TextCursorInput aria-hidden="true" />{{ t.fillForm }}
    </button>
    <button v-if="mode !== 'pages'" type="button" class="button" :disabled="saving" @click="show('pages')">
      <FilePen aria-hidden="true" />{{ t.editPages }}
    </button>
  </div>
  <PdfEditor
    v-if="mode === 'pages'"
    :file="file"
    :saving="saving"
    :inert="saving"
    @change="$emit('change', $event)"
    @save="$emit('save', $event)"
  />
  <PdfForm
    v-else-if="mode === 'form'"
    :file="file"
    :signed="form!.signed"
    :saving="saving"
    :inert="saving"
    @change="$emit('change', $event)"
    @save="$emit('save', $event)"
  />
  <template v-else>
    <p class="help">{{ form?.kind === 'xfa' ? `${t.formXfa} ${help}` : help }}</p>
    <PdfViewer v-if="!hasViewer" :file="file" />
    <iframe v-else ref="viewer" :src="`${url}#navpanes=0&view=FitH`" :title="file.name"></iframe>
  </template>
</template>

<style scoped>
.bar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  padding: 0 1rem 0.75rem;
}

.help {
  padding: 0 1rem 0.75rem;
  color: var(--muted);
}

iframe {
  flex: 1;
  width: 100%;
  border: 0;
}
</style>
