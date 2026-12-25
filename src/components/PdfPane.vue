<script setup lang="ts">
import { ArrowLeft, ClipboardList, FileDown, FileStack, Lock, LockOpen, Signature } from '@lucide/vue'
import { computed, onMounted, ref, shallowRef, useTemplateRef } from 'vue'
import { useFiles } from '@/composables/useFiles'
import { askNewPassword, choosePdfPassword, isProtected, unlocked, unlockedToRemove, withoutPassword } from '@/composables/usePdfPassword'
import { mayBreakSignature } from '@/composables/useSignatureQuestion'
import { t } from '@/i18n'
import { giveFocus } from '@/lib/focus'
import { splitName, withEnding } from '@/lib/names'
import { explainError } from '@/lib/operations'
import { checkPdf } from '@/lib/pdf'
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
const { mayCloseEditor, editorChanged, savePdfCopy } = useFiles()

const mode = ref<'view' | 'pages' | 'form'>('view')
const isStamping = ref(false)
const isMakingSmaller = ref(false)
const form = shallowRef<FormInfo | null>(null)
const editor = useTemplateRef<{ makeFile(): Promise<File | null> }>('editor')
const bar = useTemplateRef('bar')
const viewer = useTemplateRef('viewer')
const hasViewer = hasPdfViewer()
const help = computed(() => (hasViewer ? t.value.viewerHelp : t.value.noViewerHelp))

/** The file itself, or a copy without its password after someone typed that. */
const working = shallowRef(props.file)
const isLocked = ref(false)
/** A function, so the message follows the language. */
const problem = shallowRef<(() => string) | null>(null)
const isBusy = ref(false)

/** Returns false when the file can't be changed, or when someone cancelled. */
async function unlock() {
  problem.value = null
  if (working.value !== props.file) return true
  try {
    const copy = await unlocked(props.file)
    if (!copy) return false
    working.value = copy
    if (copy !== props.file) form.value = await findFields(copy)
    return true
  } catch (error) {
    problem.value = () => explainError(error)
    return false
  }
}

/** Saves a copy, so nobody loses the original with a password that they forget. */
async function changePassword() {
  if (isBusy.value) return
  isBusy.value = true
  try {
    // It starts from the saved file, without what was changed.
    if (editorChanged.value) await show('view')
    if (editorChanged.value) return
    problem.value = null
    const copy = isLocked.value ? await unlockedToRemove(props.file, working.value) : props.file
    if (!copy) return
    if ((await checkPdf(copy)).signed && !(await mayBreakSignature())) return
    const protect = isLocked.value ? withoutPassword : await askNewPassword()
    if (!protect) return
    const [ending, title] = isLocked.value
      ? [t.value.withoutPasswordName, t.value.saveWithoutPassword]
      : [t.value.protectedName, t.value.protectWithPassword]
    const suggestion = withEnding(splitName(props.file.name).base, ` - ${ending}.pdf`)
    await savePdfCopy(suggestion, async (name) => new File([copy], name, { type: copy.type }), protect, title)
  } catch (error) {
    problem.value = () => explainError(error)
  } finally {
    isBusy.value = false
  }
}

async function findFields(file: File) {
  const { findForm } = await import('@/lib/pdfForm')
  // Without an answer the viewer of the browser can still show it.
  return findForm(file).catch(() => null)
}

onMounted(async () => {
  isProtected(props.file).then((found) => (isLocked.value = found), () => {})
  form.value = await findFields(props.file)
  // Someone who is already busy in the viewer stays there.
  const isUsed = document.activeElement === viewer.value
  if (form.value?.kind === 'fields' && mode.value === 'view' && !isUsed) mode.value = 'form'
})

/** Whether the pages open to write on one of them. */
const signs = ref(false)

async function show(next: typeof mode.value, toSign = false) {
  if (!(await mayCloseEditor())) return
  if (next !== 'view' && !(await unlock())) return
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
  if (!editorChanged.value && (await unlock())) isMakingSmaller.value = true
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

async function makeFile() {
  const made = (await editor.value?.makeFile()) ?? null
  const protect = made && (await choosePdfPassword(working.value))
  return protect ? protect(made) : null
}

defineExpose({ makeFile, canPrint, print })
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
    <button v-if="mode !== 'pages'" type="button" class="button" :disabled="saving || isBusy" @click="changePassword">
      <component :is="isLocked ? LockOpen : Lock" aria-hidden="true" />{{ isLocked ? t.saveWithoutPassword : t.protectWithPassword }}
    </button>
  </div>
  <p v-if="problem" class="help problem" role="alert">{{ problem() }}</p>
  <PdfSmaller v-if="isMakingSmaller" :file="working" @close="isMakingSmaller = false" />
  <PdfEditor
    v-if="mode === 'pages'"
    ref="editor"
    :file="working"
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
    :file="working"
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

.problem {
  color: var(--danger);
}

iframe {
  flex: 1 0 12rem;
  width: 100%;
  border: 0;
}
</style>
