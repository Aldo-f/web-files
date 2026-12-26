<script lang="ts">
/** Decoding photos is heavy, so only a few at a time. */
const PARALLEL = 3
let running = 0
const waiting: (() => Promise<void>)[] = []

function startNext() {
  while (running < PARALLEL && waiting.length) {
    running++
    // The newest goes first, because that one is on screen now.
    waiting.pop()!().finally(() => {
      running--
      startNext()
    })
  }
}

function leaveQueue(action: () => Promise<void>) {
  const place = waiting.indexOf(action)
  if (place >= 0) waiting.splice(place, 1)
}

function joinQueue(action: () => Promise<void>) {
  leaveQueue(action)
  waiting.push(action)
  startNext()
}
</script>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import type { Entry } from '@/lib/folders'
import { heicToJpeg, isHeic, showsHeicThumbnails } from '@/lib/heic'
import { extensionOf } from '@/lib/names'
import { isTiff, readTiff } from '@/lib/tiff'
import { previewType } from '@/lib/preview'
import EntryIcon from './EntryIcon.vue'
import TypeLabel from './TypeLabel.vue'

const SIZE = 320
const MAX_BYTES = 40 * 1024 * 1024

const props = defineProps<{
  entry: Entry
  /** Its contents can't be read yet. */
  locked?: boolean
}>()
const box = useTemplateRef('box')
const canvas = useTemplateRef('canvas')
const ready = ref(false)

async function draw() {
  const { entry } = props
  if (entry.kind !== 'file') return
  const type = previewType(entry.name)
  const file = await entry.read()
  const shown = isHeic(entry.name)
    ? await heicToJpeg({ file, maxSide: SIZE })
    : isTiff(entry.name)
      ? (await readTiff({ file, page: 0, maxSide: SIZE })).blob
      : new File([file], '', { type: type?.mime })
  const bitmap = await createImageBitmap(shown)
  const scale = Math.min(1, SIZE / Math.max(bitmap.width, bitmap.height))
  if (canvas.value) {
    canvas.value.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.value.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.value.getContext('2d')!
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, 0, 0, canvas.value.width, canvas.value.height)
    ready.value = true
  }
  bitmap.close()
}

async function takeTurn() {
  // From here it is finished, also when it goes out of view.
  observer.disconnect()
  // Without a thumbnail the icon simply stays.
  await draw().catch(() => {})
}

const observer = new IntersectionObserver(
  (changes) => {
    if (changes.at(-1)?.isIntersecting) joinQueue(takeTurn)
    else leaveQueue(takeTurn)
  },
  { rootMargin: '200px' },
)

function watchPicture() {
  const { entry, locked } = props
  const isPicture =
    !locked &&
    entry.kind === 'file' &&
    previewType(entry.name)?.kind === 'image' &&
    extensionOf(entry.name) !== 'svg' &&
    (!isHeic(entry.name) || showsHeicThumbnails.value) &&
    (entry.size ?? 0) <= MAX_BYTES
  if (isPicture) observer.observe(box.value!)
}
onMounted(watchPicture)
watch(showsHeicThumbnails, () => {
  if (isHeic(props.entry.name)) watchPicture()
})
onBeforeUnmount(() => {
  observer.disconnect()
  leaveQueue(takeTurn)
})
</script>

<template>
  <span ref="box" class="thumbnail">
    <canvas v-show="ready" ref="canvas"></canvas>
    <template v-if="!ready">
      <EntryIcon :entry="entry" />
      <TypeLabel class="type" :entry="entry" />
    </template>
  </span>
</template>

<style scoped>
.thumbnail {
  display: grid;
  place-items: center;
  place-content: center;
  width: 100%;
  height: 7.5rem;
}

canvas {
  max-width: 100%;
  max-height: 7.5rem;
  border-radius: 3px;
  background: var(--transparent);
}

/* More specific than the size in a list. */
.thumbnail .type {
  width: auto;
  font-size: 0.8125rem;
}

svg {
  width: 2.75rem;
  height: 2.75rem;
  stroke-width: 1.25;
}
</style>
