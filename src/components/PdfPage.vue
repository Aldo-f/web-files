<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { t } from '@/i18n'
import type { Stamp } from '@/lib/pdf'
import type { PdfPages } from '@/lib/pdfPages'
import PdfStampLayer from './PdfStampLayer.vue'

/** `width` is the width of the drawing in pixels. It is shown as wide as there is room for. */
const props = defineProps<{ pages: PdfPages; index: number; turn: number; width: number; stamps: Stamp[]; label: string }>()

const box = useTemplateRef('box')
const canvas = useTemplateRef('canvas')
const size = ref({ width: 210, height: 297 })
const incomplete = ref(false)
let visible = false
let drawing: Promise<void> = Promise.resolve()
let request = 0

/** One at a time, because a canvas can't be drawn on twice at once. */
function draw() {
  if (!visible) return
  const current = ++request
  drawing = drawing.then(async () => {
    if (current !== request) return
    const { pages, index, turn, width } = props
    try {
      const next = await pages.size(index, turn)
      if (current !== request) return
      size.value = next
      const isComplete = await pages.draw(index, turn, canvas.value!, width)
      if (current === request) incomplete.value = !isComplete
    } catch (error) {
      if (current !== request) return
      // The page can still be moved or deleted.
      incomplete.value = true
      console.error(error)
    }
  })
}

const observer = new IntersectionObserver(
  (changes) => {
    if (!changes.some(({ isIntersecting }) => isIntersecting)) return
    observer.disconnect()
    visible = true
    draw()
  },
  { rootMargin: '300px' },
)

watch(() => [props.index, props.turn, props.width], draw)
onMounted(() => observer.observe(box.value!))
onBeforeUnmount(() => {
  request++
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
  box-shadow: 0 0 0 1px var(--line);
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
