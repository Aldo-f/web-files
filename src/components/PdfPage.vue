<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { t } from '@/i18n'
import type { Placed } from '@/lib/pdf'
import type { PdfPages } from '@/lib/pdfPages'
import PdfStampLayer from './PdfStampLayer.vue'

/**
 * `width` is the width of the drawing in pixels. It is shown as wide as there is room for. A `large`
 * drawing takes a lot of memory, so it is only kept while it is in view.
 */
const props = defineProps<{ pages: PdfPages; index: number; turn: number; width: number; stamps: Placed[]; label: string; large?: boolean }>()

const box = useTemplateRef('box')
const canvas = useTemplateRef('canvas')
const size = ref({ width: 210, height: 297 })
const incomplete = ref(false)
let isVisible = false
let isDrawn = false
let drawing = new AbortController()

async function draw() {
  drawing.abort()
  drawing = new AbortController()
  const { signal } = drawing
  const { pages, index, turn, width } = props
  try {
    const next = await pages.size(index, turn)
    if (signal.aborted) return
    size.value = next
    const isComplete = await pages.draw(index, turn, canvas.value!, width, signal)
    if (signal.aborted) return
    incomplete.value = !isComplete
  } catch (error) {
    if (signal.aborted) return
    // The page can still be moved or deleted.
    incomplete.value = true
    console.error(error)
  }
  isDrawn = true
}

function release() {
  canvas.value!.width = 0
  isDrawn = false
}

const observer = new IntersectionObserver((changes) => {
  isVisible = changes.at(-1)!.isIntersecting
  if (props.large && !isVisible && isDrawn) release()
  if (isDrawn) return
  // Pages that are scrolled past don't have to be drawn, so the ones in view come first.
  if (isVisible) draw()
  else drawing.abort()
}, { rootMargin: '300px' })

watch(
  () => [props.pages, props.index, props.turn, props.width],
  () => {
    isDrawn = false
    if (isVisible) draw()
  },
)
onMounted(async () => {
  observer.observe(box.value!)
  // Pages get their own size right away, so they don't move while someone scrolls.
  if (props.large) size.value = await props.pages.size(props.index, props.turn).catch(() => size.value)
})
onBeforeUnmount(() => {
  drawing.abort()
  observer.disconnect()
})
</script>

<template>
  <div ref="box" class="page" :style="{ '--ratio': size.width / size.height }">
    <canvas ref="canvas" role="img" :aria-label="label"></canvas>
    <slot :size="size">
      <PdfStampLayer v-for="stamp in stamps" :key="stamp.id" :stamp="stamp" :turn="turn" :size="size" />
    </slot>
    <span v-if="incomplete" class="incomplete">{{ t.pageIncomplete }}</span>
  </div>
</template>

<style scoped>
.page {
  position: relative;
  container-type: size;
  aspect-ratio: var(--ratio);
  overflow: hidden;
  background: #fff;
  /* A contrast theme removes shadows, but not this. */
  outline: 1px solid var(--line);
}

canvas {
  display: block;
  width: 100%;
  height: 100%;
}
.incomplete {
  position: absolute;
  inset: auto 0 0;
  padding: 0.25rem;
  background: #fff;
  color: #000;
  font-size: 0.75rem;
  line-height: 1.2;
  text-align: center;
}
</style>
