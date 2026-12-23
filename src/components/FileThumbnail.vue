<script lang="ts">
/** Decoding photos is heavy, so only a few at a time. */
const PARALLEL = 3
let running = 0
const waiting: (() => void)[] = []

async function inTurn(action: () => Promise<void>) {
  if (running >= PARALLEL) await new Promise<void>((resolve) => waiting.push(resolve))
  running++
  try {
    await action()
  } finally {
    running--
    waiting.shift()?.()
  }
}
</script>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue'
import type { Entry } from '@/lib/folders'
import { extensionOf } from '@/lib/names'
import { previewType } from '@/lib/preview'
import EntryIcon from './EntryIcon.vue'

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
let active = true

async function draw() {
  const { entry } = props
  if (!active || entry.kind !== 'file') return
  const type = previewType(entry.name)
  const bitmap = await createImageBitmap(new File([await entry.read()], '', { type: type?.mime }))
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

const observer = new IntersectionObserver(
  ([first]) => {
    if (!first?.isIntersecting) return
    observer.disconnect()
    // Without a thumbnail the icon simply stays.
    inTurn(draw).catch(() => {})
  },
  { rootMargin: '200px' },
)

onMounted(() => {
  const { entry, locked } = props
  const isPicture =
    !locked &&
    entry.kind === 'file' &&
    previewType(entry.name)?.kind === 'image' &&
    extensionOf(entry.name) !== 'svg' &&
    (entry.size ?? 0) <= MAX_BYTES
  if (isPicture) observer.observe(box.value!)
})
onBeforeUnmount(() => {
  active = false
  observer.disconnect()
})
</script>

<template>
  <span ref="box" class="thumbnail">
    <canvas v-show="ready" ref="canvas"></canvas>
    <EntryIcon v-if="!ready" :entry="entry" />
  </span>
</template>

<style scoped>
.thumbnail {
  display: grid;
  place-items: center;
  width: 100%;
  height: 7.5rem;
}

canvas {
  max-width: 100%;
  max-height: 7.5rem;
  border-radius: 3px;
}

svg {
  width: 2.75rem;
  height: 2.75rem;
  stroke-width: 1.25;
}
</style>
