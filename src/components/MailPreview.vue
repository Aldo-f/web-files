<script setup lang="ts">
import { FolderOpen, Paperclip } from '@lucide/vue'
import { computed, shallowRef, watch } from 'vue'
import { useFiles } from '@/composables/useFiles'
import { t } from '@/i18n'
import type { FileEntry } from '@/lib/folders'
import type { Mail, MailHtml } from '@/lib/mail'
import { formatDate, formatSize } from '@/lib/names'
import { riskOf, type Risk } from '@/lib/risk'
import FileName from './FileName'
import RiskIcon from './RiskIcon.vue'

/** `shown` is already cleaned by `showMail`, and null for a message with only plain text. */
const props = defineProps<{ mail: Mail; shown: MailHtml | null; attachments: FileEntry[] }>()
const { openAttachment } = useFiles()

const fields = computed(() => [
  { label: t.value.mailSubject, value: props.mail.subject },
  { label: t.value.mailFrom, value: props.mail.from },
  { label: t.value.mailTo, value: props.mail.to },
  { label: t.value.mailCc, value: props.mail.cc },
  { label: t.value.mailDate, value: props.mail.date && formatDate(props.mail.date) },
].filter(({ value }) => value))

const isEmpty = computed(() => !props.mail.text.trim() && !props.shown?.html.trim())

const risks = shallowRef<(Risk | null)[]>([])
watch(
  () => props.attachments,
  async (attachments) => {
    const found = await Promise.all(attachments.map(riskOf))
    if (attachments === props.attachments) risks.value = found
  },
  { immediate: true },
)
</script>

<template>
  <dl data-print translate="no">
    <template v-for="{ label, value } in fields" :key="label">
      <dt translate="yes">{{ label }}</dt>
      <dd>{{ value }}</dd>
    </template>
  </dl>
  <section v-if="attachments.length" class="attachments" :aria-label="t.attachments">
    <ul data-print>
      <li v-for="(attachment, index) in attachments" :key="attachment.name">
        <Paperclip aria-hidden="true" />
        <button type="button" @click="openAttachment(attachment.name)"><FileName :name="attachment.name" /></button>
        <small>{{ formatSize(attachment.size ?? 0) }}</small>
        <RiskIcon v-if="risks[index]" :risk="risks[index]" word />
      </li>
    </ul>
    <button type="button" class="button" @click="openAttachment()">
      <FolderOpen aria-hidden="true" />{{ t.openAttachments }}
    </button>
  </section>
  <p v-if="mail.isSealed" class="note">{{ t.mailSealed }}</p>
  <p v-else-if="mail.hasOtherText" class="note">{{ t.mailOtherText }}</p>
  <p v-if="shown?.hasOutsidePictures" class="note">{{ t.outsidePictures }}</p>

  <!-- Focusable, so it can be scrolled with the keyboard. -->
  <div v-if="!isEmpty" class="page" tabindex="0" role="region" :aria-label="t.mailText">
    <!-- eslint-disable-next-line vue/no-v-html -->
    <div v-if="shown" class="message" data-print translate="no" v-html="shown.html"></div>
    <div v-else class="message plain" data-print translate="no">{{ mail.text }}</div>
  </div>
</template>

<style scoped>
dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.25rem 1rem;
  padding: 0 1rem 0.75rem;
}

dt,
.note,
small {
  color: var(--muted);
}

dd {
  /* A message to many people would otherwise push the text away. */
  max-height: 6rem;
  margin: 0;
  overflow: auto;
  overflow-wrap: anywhere;
}

.attachments {
  display: grid;
  justify-items: start;
  gap: 0.5rem;
  padding: 0 1rem 0.75rem;
}

.attachments ul {
  display: grid;
  gap: 0.25rem;
  width: 100%;
  max-height: 10rem;
  overflow: auto;
}

li {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

li > svg {
  flex: none;
  width: 1.125rem;
  color: var(--muted);
}

li button {
  min-width: 0;
  min-height: 1.5rem;
  border: 0;
  padding: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-align: start;
  text-decoration: underline;
  text-underline-offset: 0.2em;
  overflow-wrap: anywhere;
  cursor: pointer;
}

small {
  white-space: nowrap;
}

.note {
  padding: 0 1rem 0.75rem;
}

.page {
  flex: 1 0 12rem;
  border-block: 1px solid var(--line);
  background: var(--surface);
  overflow: auto;
}

.page:focus-visible {
  outline-offset: -2px;
}

.message {
  max-width: 80ch;
  padding: 1rem;
  overflow-wrap: anywhere;
}

.plain,
.message :deep(pre) {
  font-family: inherit;
  white-space: pre-wrap;
}

.message :deep(:is(p, ul, ol, h1, h2, h3, h4, h5, h6, blockquote)) {
  margin-block: 0 0.75rem;
}

.message :deep(:is(ul, ol)) {
  padding-inline-start: 1.5rem;
  list-style: revert;
}

.message :deep(blockquote) {
  padding-inline-start: 0.75rem;
  border-inline-start: 2px solid var(--line);
}

/* Emails use tables for their layout. */
.message :deep(:is(td, th)) {
  padding: 0;
  text-align: start;
  vertical-align: top;
}

.message :deep(img) {
  max-width: 100%;
  height: auto;
}
</style>
