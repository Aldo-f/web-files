<script setup lang="ts">
import { ArrowLeft, ClipboardList, FileDown, FileStack, Signature } from '@lucide/vue'
import { computed, onMounted, ref, shallowRef, useTemplateRef } from 'vue'
import { useFiles } from '@/composables/useFiles'
import { t } from '@/i18n'
import { giveFocus } from '@/lib/focus'
import type { FormInfo } from '@/lib/pdfForm'
import { hasPdfViewer } from '@/lib/pdfViewer'
import { showName } from '@/lib/showName'
import { part } from './part'

const PdfEditor = part(() => import('./PdfEditor.vue'))
const PdfViewer = part(() => import('./PdfViewer.vue'))
const PdfForm = part(() => import('./PdfForm.vue'))
const PdfSmaller = part(() => import('./PdfSmaller.vue'))

const props = defineProps<{ url: string; file: File; saving: boolean }>()
defineEmits<{ change: [changed: boolean]; save: [] }>()
const { mayCloseEditor, editorChanged } = useFiles()

const mode = ref<'view' | 'pages' | 'form'>('view')
const isStamping = ref(false)
const isMakingSmaller = ref(false)
const form = shallowRef<FormInfo | null>(null)
const editor = useTemplateRef<{ makeFile(): Promise<File | null> }>('editor')
const bar = useTemplateRef('bar')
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

/** Whether the pages open to write on one of them. */
const signs = ref(false)

async function show(next: typeof mode.value, toSign = false) {
  if (!(await mayCloseEditor())) return
  mode.value = next
  signs.value = toSign
  // The file stays open, but what was changed is gone.
  editorChanged.value = false
  // The button that was used is gone.
  giveFocus(() => bar.value?.querySelector('button'))
}

async function makeSmaller() {
  // It starts from the saved file, without the answers that were typed.
  if (editorChanged.value) await show('view')
  if (!editorChanged.value) isMakingSmaller.value = true
}

/** The browser prints a PDF from its own viewer. */
const canPrint = computed(() => mode.value === 'view' && hasViewer)
const isPrintRefused = ref(false)

function print() {
  try {
    viewer.value!.contentWindow!.print()
    isPrintRefused.value = false
  } catch {
    isPrintRefused.value = true
  }
}

defineExpose({ makeFile: async () => editor.value?.makeFile() ?? null, canPrint, print })
</script>

<template>
  <!-- Adding to a page has its own way back. -->
  <div v-show="!isStamping" ref="bar" class="pdf-bar">
    <!-- First, so it stays under the pointer when the form appears. -->
    <button v-if="mode !== 'pages'" type="button" class="button" :disabled="saving" @click="show('pages')">
      <FileStack aria-hidden="true" />{{ t.editPages }}
    </button>
    <button v-if="mode !== 'pages'" type="button" class="button" :disabled="saving" @click="show('pages', true)">
      <Signature aria-hidden="true" />{{ t.addToPage }}
    </button>
    <button v-if="mode !== 'view'" type="button" class="button" :disabled="saving" @click="show('view')">
      <ArrowLeft aria-hidden="true" />{{ t.backToPreview }}
    </button>
    <button v-if="form?.kind === 'fields' && mode !== 'form'" type="button" class="button" :disabled="saving" @click="show('form')">
      <ClipboardList aria-hidden="true" />{{ t.fillForm }}
    </button>
    <button v-if="mode !== 'pages'" type="button" class="button" :disabled="saving" @click="makeSmaller">
      <FileDown aria-hidden="true" />{{ t.makeSmaller }}
    </button>
  </div>
  <PdfSmaller v-if="isMakingSmaller" :file="file" @close="isMakingSmaller = false" />
  <PdfEditor
    v-if="mode === 'pages'"
    ref="editor"
    :file="file"
    :signs="signs"
    :saving="saving"
    :inert="saving"
    @change="$emit('change', $event)"
    @save="$emit('save')"
    @stamping="isStamping = $event"
  />
  <PdfForm
    v-else-if="mode === 'form'"
    ref="editor"
    :file="file"
    :signed="form!.signed"
    :saving="saving"
    :inert="saving"
    @change="$emit('change', $event)"
    @save="$emit('save')"
  />
  <template v-else>
    <p v-if="isPrintRefused" class="help" role="alert">{{ t.printRefused }}</p>
    <p class="help">{{ form?.kind === 'xfa' ? `${t.formXfa} ${help}` : help }}</p>
    <PdfViewer v-if="!hasViewer" :file="file" />
    <!-- A new one for another file, because changing the address adds a step for the Back button. -->
    <iframe v-else ref="viewer" translate="no" :key="url" :src="`${url}#navpanes=0&view=FitH`" :title="showName(file.name)"></iframe>
  </template>
</template>

<style scoped>
.pdf-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  padding: 0 1rem 0.75rem;
}

.pdf-bar .button {
  white-space: normal;
}

.help {
  padding: 0 1rem 0.75rem;
  color: var(--muted);
}

iframe {
  flex: 1 0 12rem;
  width: 100%;
  border: 0;
}
</style>
