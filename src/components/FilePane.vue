<script setup lang="ts">
import { Download, Pencil, Save, X } from '@lucide/vue'
import { onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useFiles } from '@/composables/useFiles'
import { t } from '@/i18n'
import type { FileEntry } from '@/lib/folders'
import { formatSize } from '@/lib/names'
import { explainError } from '@/lib/operations'
import { previewType, readText, type PreviewKind, type TextContent } from '@/lib/preview'

/** Files inside a zip are unpacked into memory to show them. */
const MEMORY_LIMIT = 300 * 1024 * 1024

const { opened, archive, editorChanged, closeFile, rename, saveText, downloadItems } = useFiles()

const kind = ref<PreviewKind | null>(null)
const url = ref('')
const content = shallowRef<TextContent | null>(null)
const text = ref('')
/** A function, so the message follows the language. */
const message = shallowRef<(() => string) | null>(null)
const saving = ref(false)

let request = 0

function clear() {
  if (url.value) URL.revokeObjectURL(url.value)
  url.value = ''
  kind.value = null
  content.value = null
  text.value = ''
}

async function load(entry: FileEntry) {
  const current = ++request
  clear()
  const type = previewType(entry.name)
  if (!type) {
    message.value = () => t.value.noPreview
    return
  }
  if (archive.value && (entry.size ?? 0) > MEMORY_LIMIT) {
    message.value = () => t.value.tooLargeInZip
    return
  }
  message.value = () => t.value.loadingPreview
  try {
    const file = await entry.read()
    const result = type.kind === 'text' ? await readText(file) : null
    if (current !== request) return
    if (result) {
      content.value = result
      text.value = result.text
    } else {
      url.value = URL.createObjectURL(new File([file], entry.name, { type: type.mime }))
    }
    kind.value = type.kind
    message.value = null
  } catch (error) {
    if (current === request) message.value = () => t.value.cantShow(explainError(error))
  }
}

watch(
  opened,
  (entry) => {
    // Saving swaps in the saved version. Keep the editor, with its cursor and undo history.
    if (entry && !saving.value) load(entry)
  },
  { immediate: true, flush: 'sync' },
)
onBeforeUnmount(() => {
  request++
  clear()
})

async function save() {
  if (!content.value || !opened.value || saving.value) return
  saving.value = true
  await saveText(content.value.encode(text.value, opened.value.name))
  saving.value = false
}

function failed() {
  kind.value = null
  message.value = () => t.value.previewFailed
}
</script>

<template>
  <section v-if="opened" aria-labelledby="pane-title">
    <header>
      <h2 id="pane-title">
        {{ opened.name }}
        <small v-if="opened.size !== null">{{ formatSize(opened.size) }}</small>
      </h2>
      <button type="button" class="icon-button" :title="t.rename" :aria-label="t.rename" @click="rename(opened)">
        <Pencil aria-hidden="true" />
      </button>
      <button type="button" class="icon-button" :title="t.download" :aria-label="t.download" :disabled="editorChanged" @click="downloadItems([opened])">
        <Download aria-hidden="true" />
      </button>
      <button type="button" class="icon-button" :title="t.close" :aria-label="t.closeFile" @click="closeFile">
        <X aria-hidden="true" />
      </button>
    </header>

    <p v-if="message" class="message" role="status">{{ message() }}</p>
    <div v-else-if="kind === 'image'" class="media">
      <img :src="url" :alt="opened.name" @error="failed" />
    </div>
    <div v-else-if="kind === 'video'" class="media">
      <video :src="url" controls @error="failed"></video>
    </div>
    <div v-else-if="kind === 'audio'" class="media">
      <audio :src="url" controls @error="failed"></audio>
    </div>
    <iframe v-else-if="kind === 'pdf'" :src="`${url}#navpanes=0&view=FitH`" :title="opened.name"></iframe>
    <template v-else-if="content">
      <p v-if="content.viewOnly" class="note">{{ t.viewOnly[content.viewOnly] }}</p>
      <textarea
        v-model="text"
        :aria-label="t.contentsOf(opened.name)"
        :readonly="!!content.viewOnly"
        spellcheck="false"
        @input="editorChanged = true"
        @keydown.ctrl.s.prevent="editorChanged && save()"
      ></textarea>
      <footer v-if="!content.viewOnly">
        <span role="status">{{ editorChanged ? t.notSaved : '' }}</span>
        <button type="button" class="button primary" :disabled="!editorChanged || saving" @click="save">
          <Save aria-hidden="true" />{{ t.save }}
        </button>
      </footer>
    </template>
  </section>
</template>

<style scoped>
section {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  border-inline-start: 1px solid var(--line);
  background: var(--panel);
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

.media {
  display: grid;
  flex: 1;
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

iframe {
  flex: 1;
  width: 100%;
  border: 0;
}

textarea {
  flex: 1;
  width: 100%;
  min-height: 12rem;
  padding: 0.75rem 1rem;
  border: 0;
  border-block: 1px solid var(--line);
  background: var(--surface);
  font: 0.875rem/1.5 'Cascadia Mono', Consolas, ui-monospace, monospace;
  resize: none;
}

textarea:focus-visible {
  outline-offset: -2px;
}

footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 0.75rem;
  padding: 0.625rem 1rem;
  color: var(--muted);
}

.message,
.note {
  padding: 0 1rem 0.75rem;
  color: var(--muted);
}
</style>
