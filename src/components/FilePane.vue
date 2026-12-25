<script setup lang="ts">
import { Download, TextCursorInput, Save, Printer, X } from '@lucide/vue'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useFiles } from '@/composables/useFiles'
import { locale, t } from '@/i18n'
import { isAnimated } from '@/lib/animated'
import type { FileEntry } from '@/lib/folders'
import { HEIC_LIMIT, HeicError, heicToJpeg, isHeic } from '@/lib/heic'
import { fitsInMemory, holdFile } from '@/lib/hold'
import { giveFocus } from '@/lib/focus'
import { attachmentFolder, readMail, showMail, type Mail, type MailHtml } from '@/lib/mail'
import { formatSize, splitName } from '@/lib/names'
import { OFFICE_LIMIT, OfficeLockedError, OfficeTooLargeError, readDocument, readSheets, type Sheet, type WordPreview } from '@/lib/office'
import { lacksSound } from '@/lib/matroska'
import { explainError } from '@/lib/operations'
import { isMissingPart } from '@/lib/parts'
import { hasPdfViewer } from '@/lib/pdfViewer'
import { showForPrint } from '@/lib/print'
import { isTable, previewType, previewUrl, readText, SVG_LIMIT, type TextContent } from '@/lib/preview'
import { riskOf, type Risk } from '@/lib/risk'
import { showName } from '@/lib/showName'
import ChecksumBox from './ChecksumBox.vue'
import FileName from './FileName'
import { part } from './part'
import PdfPane from './PdfPane.vue'
import RiskIcon from './RiskIcon.vue'

const CsvEditor = part(() => import('./CsvEditor.vue'))
const ImageEditor = part(() => import('./ImageEditor.vue'))
const OfficePreview = part(() => import('./OfficePreview.vue'))
const MailPreview = part(() => import('./MailPreview.vue'))
const TextEditor = part(() => import('./TextEditor.vue'))

/** Files inside a zip are unpacked into memory to show them. */
const MEMORY_LIMIT = 300 * 1024 * 1024

/** Pictures that can be saved without their hidden details, straight from the file. */
const HELD_PICTURES = new Set(['image/jpeg', 'image/png', 'image/webp'])

type Preview =
  | { kind: 'image'; url: string; file: File; mime: string; isAnimated: boolean }
  | { kind: 'video' | 'audio'; url: string; mime: string; lacksSound: boolean }
  | { kind: 'pdf'; url: string; file: File }
  | { kind: 'text'; content: TextContent; file: File; isTable: boolean }
  | { kind: 'document'; word: WordPreview }
  | { kind: 'sheet'; sheets: Sheet[] }
  | { kind: 'mail'; mail: Mail; shown: MailHtml | null; attachments: FileEntry[] }

defineProps<{ blocked?: boolean }>()
const { opened, here, openedIsOutdated, showsContents, current: location, archive, editorChanged, closeFile, rename, saveFile, saveOpened, makeOpened, isBlocked, isJustSaved, downloadItems, saveJpg, inTrash } = useFiles()

const preview = shallowRef<Preview | null>(null)
const risk = shallowRef<Risk | null>(null)
/** A function, so the message follows the language. */
const message = shallowRef<(() => string) | null>(null)
/** From the click on Save until the file is saved or failed. Making the file takes part of that time. */
const saving = ref(false)
/** `print` is only there for a PDF, which the browser prints itself. */
const editor = useTemplateRef<{ makeFile(): Promise<File | null>; canPrint?: boolean; print?(): void }>('editor')

/** The browser gives no error when it can play the sound of a video, but not the picture. */
const hasOnlySound = ref(false)

let request = 0

function clear() {
  if (preview.value && 'url' in preview.value) URL.revokeObjectURL(preview.value.url)
  preview.value = null
  hasOnlySound.value = false
}

/** Without the advice to open a dangerous file in another program. */
const tooLarge = (advice: string) =>
  risk.value?.level === 'danger' ? t.value.fileLarge : `${t.value.fileLarge} ${advice}`

/** Returns why a file can't be shown, or null when it can be tried. */
function obstacle(entry: FileEntry): (() => string) | null {
  const type = previewType(entry.name)
  const size = entry.size ?? 0
  if (!type) return () => t.value.noPreview + (isDangerous() ? '' : ` ${t.value.canStillDownload}`)
  if (archive.value && size > MEMORY_LIMIT) return () => (isDangerous() ? t.value.cantShow('').trim() : t.value.tooLargeInZip)
  if (type.mime === 'image/svg+xml' && size > SVG_LIMIT) return () => tooLarge(t.value.pictureLarge)
  if (type.mime === 'image/heic' && size > HEIC_LIMIT) return () => tooLarge(t.value.pictureLarge)
  if ((type.kind === 'document' || type.kind === 'sheet') && size > OFFICE_LIMIT) {
    return () => tooLarge(t.value.officeLarge)
  }
  return null
}

async function read(entry: FileEntry): Promise<Preview> {
  const { kind, mime } = previewType(entry.name)!
  const file = await entry.read()
  showsContents(entry, file)
  if (kind === 'text') {
    const content = await readText(file)
    if (await isBlocked(here.value)) content.viewOnly ??= 'blocked'
    return { kind, content, file, isTable: isTable(entry.name) }
  }
  if (mime === 'image/heic') {
    const jpeg = new File([await heicToJpeg({ file })], entry.name, { type: 'image/jpeg' })
    return { kind: 'image', mime, url: await previewUrl(jpeg), file: jpeg, isAnimated: false }
  }
  if (kind === 'document') return { kind, word: await readDocument(file, entry.name) }
  if (kind === 'sheet') return { kind, sheets: await readSheets(file, locale.value, entry.name) }
  if (kind === 'mail') {
    const mail = await readMail(file, entry.name)
    const attachments = (await attachmentFolder(mail, entry.name).list()) as FileEntry[]
    return { kind, mail, shown: await showMail(mail), attachments }
  }
  // Changed pages and photos are saved from this file, also when its original was changed or replaced meanwhile.
  const canChange = entry.version || !location.value?.onDisk
  const isHeld = (kind === 'pdf' || HELD_PICTURES.has(mime)) && canChange && fitsInMemory(file.size)
  const typed = new File([isHeld ? await holdFile(file) : file], entry.name, { type: mime })
  const url = await previewUrl(typed)
  if (kind === 'pdf') return { kind, url, file: typed }
  return kind === 'image' ? { kind, mime, url, file: typed, isAnimated: await isAnimated(typed) } : { kind, mime, url, lacksSound: mime === 'video/x-matroska' && (await lacksSound(typed)) }
}

/** Only use this when a text is shown, because the check can finish after the preview fails. */
const isDangerous = () => risk.value?.level === 'danger'

function brokenMessage() {
  return isDangerous() ? t.value.cantShow('').trim() : t.value.previewFailed
}

async function load(entry: FileEntry) {
  const current = ++request
  clear()
  saving.value = false
  risk.value = null
  riskOf(entry).then((found) => {
    if (current === request) risk.value = found
  })
  message.value = obstacle(entry)
  if (message.value) return
  message.value = () => t.value.loadingPreview
  try {
    const result = await read(entry)
    if (current !== request) {
      if ('url' in result) URL.revokeObjectURL(result.url)
      return
    }
    preview.value = result
    message.value = null
  } catch (error) {
    if (current !== request) return
    if (error instanceof OfficeTooLargeError) {
      message.value = () => tooLarge(t.value.officeLarge)
      return
    }
    if (error instanceof HeicError && error.problem !== 'damaged') {
      message.value = error.problem === 'slow' ? () => t.value.photoSlow : () => tooLarge(t.value.pictureLarge)
      return
    }
    if (error instanceof OfficeLockedError) {
      message.value = () => t.value.officeLocked
      return
    }
    const isBroken = !(error instanceof DOMException)
    message.value = () => {
      if (isMissingPart(error)) return explainError(error)
      return isBroken ? brokenMessage() : t.value.cantShow(explainError(error))
    }
  }
}

watch(
  opened,
  (entry) => {
    // Saving swaps in the saved version. Keep the text editor, with its cursor and undo history.
    if (entry && !(isJustSaved(entry) && preview.value?.kind === 'text')) load(entry)
  },
  { immediate: true, flush: 'sync' },
)
onBeforeUnmount(() => {
  request++
  clear()
})

async function save() {
  if (saving.value || !editor.value) return false
  const current = request
  const button = document.activeElement
  saving.value = true
  const isSaved = await saveFile(editor.value.makeFile)
  if (current !== request) return isSaved
  saving.value = false
  // The editor can't have focus while it is saved. It is still open when that is cancelled or fails.
  giveFocus(() => (button instanceof HTMLElement ? button : null))
  return isSaved
}
saveOpened.value = save
makeOpened.value = async () => editor.value?.makeFile() ?? null

function failed() {
  clear()
  message.value = brokenMessage
}

// --- Printing ------------------------------------------------------------

const ON_PAPER = new Set<Preview['kind']>(['image', 'text', 'document', 'sheet', 'mail'])
const canPrint = computed(() => {
  const kind = preview.value?.kind
  return kind === 'pdf' ? !!editor.value?.canPrint : !!kind && ON_PAPER.has(kind)
})
const body = useTemplateRef('body')
let afterPrint = () => {}

/** Also for Ctrl + P, so not in the button. */
function beforePrint() {
  afterPrint()
  // Someone else can be looking now, see lib/away.ts.
  const isAway = document.documentElement.classList.contains('away')
  if (isAway || !opened.value || !preview.value || !body.value) return
  if (preview.value.kind !== 'pdf' && !canPrint.value) return
  // The page itself can't print a PDF, so then the paper says how to do that.
  const contents = preview.value.kind !== 'pdf' ? body.value : hasPdfViewer() ? t.value.printPdf : t.value.printNoViewer
  const restore = showForPrint(contents, showName(splitName(opened.value.name).base))
  afterPrint = () => {
    restore()
    afterPrint = () => {}
  }
}
const donePrinting = () => afterPrint()

function print() {
  if (editor.value?.print) editor.value.print()
  else window.print()
}

onMounted(() => {
  window.addEventListener('beforeprint', beforePrint)
  window.addEventListener('afterprint', donePrinting)
})
onBeforeUnmount(() => {
  window.removeEventListener('beforeprint', beforePrint)
  window.removeEventListener('afterprint', donePrinting)
  afterPrint()
})

const title = useTemplateRef('title')
defineExpose({ focusTitle: () => title.value?.focus() })
</script>

<template>
  <section v-if="opened" aria-labelledby="pane-title">
    <header>
      <h2 id="pane-title" ref="title" tabindex="-1">
        <FileName :name="opened.name" />
        <small v-if="opened.size !== null">{{ formatSize(opened.size) }}</small>
      </h2>
      <button type="button" class="icon-button" :title="t.rename" :aria-label="t.rename" :disabled="blocked" @click="rename(opened)">
        <TextCursorInput aria-hidden="true" />
      </button>
      <button v-if="canPrint" type="button" class="icon-button" :title="t.print" :aria-label="t.print" @click="print">
        <Printer aria-hidden="true" />
      </button>
      <button type="button" class="icon-button" :title="t.download" :aria-label="t.download" @click="downloadItems([opened])">
        <Download aria-hidden="true" />
      </button>
      <button type="button" class="icon-button" :title="t.close" :aria-label="t.closeFile" @click="closeFile">
        <X aria-hidden="true" />
      </button>
    </header>

    <div ref="body" class="body">
      <p v-if="risk" class="risk" :class="risk.level">
        <RiskIcon :risk="risk" aria-hidden="true" />
        <span><strong>{{ t.riskLevels[risk.level] }}.</strong> {{ t.risks[risk.reason](risk.actual) }}<template v-if="risk.level === 'danger' && !location?.onDisk">{{ ` ${t.deleteOriginal}` }}</template></span>
      </p>

      <p v-if="openedIsOutdated" class="risk" role="status">{{ t.fileOutdated }}</p>

      <p v-if="message" class="message" role="status">{{ message() }}</p>
      <template v-else-if="preview">
        <ImageEditor
          v-if="preview.kind === 'image'"
          ref="editor"
          :key="preview.url"
          :name="opened.name"
          :url="preview.url"
          :file="preview.file"
          :mime="preview.mime"
          :animated="preview.isAnimated"
          :changed="editorChanged"
          :saving="saving"
          :inert="saving"
          @change="editorChanged = $event"
          @save="save"
          @failed="failed"
        />
        <template v-else-if="preview.kind === 'video'">
          <p v-if="hasOnlySound" class="note" role="status">{{ t.onlySound }}</p>
          <p v-else-if="preview.lacksSound" class="note" role="status">{{ t.lacksSound }}</p>
          <div class="media">
            <video
              :src="preview.url"
              controls
              @loadedmetadata="hasOnlySound = ($event.target as HTMLVideoElement).videoWidth === 0"
              @error="failed"
            ></video>
          </div>
        </template>
        <div v-else-if="preview.kind === 'audio'" class="media">
          <audio :src="preview.url" controls @error="failed"></audio>
        </div>
        <PdfPane
          v-else-if="preview.kind === 'pdf'"
          ref="editor"
          :key="preview.url"
          :url="preview.url"
          :file="preview.file"
          :saving="saving"
          @change="editorChanged = $event"
          @save="save"
        />
        <CsvEditor
          v-else-if="preview.kind === 'text' && preview.isTable"
          ref="editor"
          :key="request"
          :name="opened.name"
          :file="preview.file"
          :content="preview.content"
          :changed="editorChanged"
          :saving="saving"
          @change="editorChanged = true"
          @save="save"
        />
        <TextEditor
          v-else-if="preview.kind === 'text'"
          ref="editor"
          :key="request"
          :name="opened.name"
          :content="preview.content"
          :changed="editorChanged"
          :saving="saving"
          @change="editorChanged = true"
          @save="save"
        />
        <OfficePreview v-else-if="preview.kind === 'document'" :word="preview.word" />
        <OfficePreview v-else-if="preview.kind === 'sheet'" :key="request" :sheets="preview.sheets" />
        <MailPreview
          v-else-if="preview.kind === 'mail'"
          :key="request"
          :mail="preview.mail"
          :shown="preview.shown"
          :attachments="preview.attachments"
        />
      </template>
      <div v-if="preview?.kind === 'image' && isHeic(opened.name) && !inTrash" class="photo">
        <p>{{ t.photoNote }}</p>
        <button type="button" class="button" @click="saveJpg(opened, preview.file)">
          <Save aria-hidden="true" />{{ t.saveAsJpg }}
        </button>
      </div>

      <ChecksumBox :key="opened.name" :entry="opened" />
    </div>
  </section>
</template>

<style scoped>
section {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  grid-row: 1 / -1;
  border-inline-start: 1px solid var(--line);
}

header,
.body {
  background: var(--panel);
}

.body {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  overflow-y: auto;
}

header {
  display: flex;
  align-items: flex-start;
  padding: 0.75rem 0.5rem 0.75rem 1rem;
}

h2 {
  flex: 1;
  min-width: 0;
  padding-block: 0.25rem;
  font-size: 1rem;
  overflow-wrap: anywhere;
}

small {
  font-size: 0.8125rem;
  font-weight: 400;
  color: var(--muted);
  white-space: nowrap;
}

.photo {
  display: grid;
  justify-items: start;
  gap: 0.5rem;
  padding: 0 1rem 0.75rem;
  color: var(--muted);
}

.media {
  display: grid;
  flex: 1 0 12rem;
  place-items: center;
  min-height: 0;
  padding: 0 1rem 1rem;
}

.media > * {
  max-width: 100%;
  max-height: 100%;
  min-height: 0;
}

audio {
  width: 100%;
}

.risk {
  display: flex;
  gap: 0.625rem;
  margin: 0 1rem 0.75rem;
  padding: 0.625rem 0.75rem;
  border: 1px solid var(--caution);
  border-radius: var(--radius);
  background: var(--surface);
}

.risk.danger {
  border-color: var(--danger);
  background: var(--danger-surface);
}

.note {
  padding: 0 1rem 0.75rem;
  color: var(--muted);
}

.message {
  flex: 1;
  padding: 0 1rem 0.75rem;
  color: var(--muted);
}

/* The app shows a message between the name and the contents. */
@media (max-width: 64rem) {
  section {
    display: contents;
  }

  header,
  .body {
    grid-column: 2;
  }

  header {
    order: 1;
  }

  .body {
    order: 3;
  }
}

@media (max-width: 48rem) {
  .body {
    flex: 1 0 auto;
    overflow: visible;
  }
}
</style>
