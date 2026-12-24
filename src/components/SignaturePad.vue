<script setup lang="ts">
import { ref, useTemplateRef } from 'vue'
import { t } from '@/i18n'
import { followDrag, type Drag } from '@/lib/drag'

const WIDTH = 900
const HEIGHT = 360
const LINE = 7
const MARGIN = 6
const INK = '#10182b'

const emit = defineEmits<{ place: [image: string, ratio: number]; cancel: [] }>()
const canvas = useTemplateRef('canvas')
const empty = ref(true)
/** The part that is drawn on, so the empty space around it can be left out. */
let area = { left: WIDTH, top: HEIGHT, right: 0, bottom: 0 }

function draw(event: PointerEvent): Drag {
  const element = canvas.value!
  const context = element.getContext('2d')!
  const bounds = element.getBoundingClientRect()
  Object.assign(context, { lineWidth: LINE, lineCap: 'round', lineJoin: 'round', strokeStyle: INK, fillStyle: INK })
  const point = ({ clientX, clientY }: PointerEvent) => ({
    x: ((clientX - bounds.left) / bounds.width) * WIDTH,
    y: ((clientY - bounds.top) / bounds.height) * HEIGHT,
  })
  let last = point(event)
  const line = (moved: PointerEvent) => {
    const next = point(moved)
    context.beginPath()
    context.moveTo(last.x, last.y)
    context.lineTo(next.x, next.y)
    context.stroke()
    last = next
    area = {
      left: Math.min(area.left, next.x),
      top: Math.min(area.top, next.y),
      right: Math.max(area.right, next.x),
      bottom: Math.max(area.bottom, next.y),
    }
  }
  // A line without length is not drawn, so a tap needs its own dot.
  context.beginPath()
  context.arc(last.x, last.y, LINE / 2, 0, 2 * Math.PI)
  context.fill()
  line(event)
  empty.value = false
  return { move: line }
}

function clear() {
  canvas.value!.getContext('2d')!.clearRect(0, 0, WIDTH, HEIGHT)
  area = { left: WIDTH, top: HEIGHT, right: 0, bottom: 0 }
  empty.value = true
}

function place() {
  const space = LINE / 2 + MARGIN
  const left = Math.max(0, Math.floor(area.left - space))
  const top = Math.max(0, Math.floor(area.top - space))
  const width = Math.min(WIDTH, Math.ceil(area.right + space)) - left
  const height = Math.min(HEIGHT, Math.ceil(area.bottom + space)) - top
  const cut = document.createElement('canvas')
  cut.width = width
  cut.height = height
  cut.getContext('2d')!.drawImage(canvas.value!, -left, -top)
  emit('place', cut.toDataURL('image/png'), height / width)
}
</script>

<template>
  <div class="pad">
    <p>{{ t.signatureHelp }} {{ t.signatureNote }}</p>
    <canvas ref="canvas" :width="WIDTH" :height="HEIGHT" role="img" :aria-label="t.signatureHelp" @pointerdown.prevent="followDrag($event, () => draw($event))"></canvas>
    <div class="actions">
      <button type="button" class="button" @click="emit('cancel')">{{ t.cancel }}</button>
      <button type="button" class="button" :disabled="empty" @click="clear">{{ t.clear }}</button>
      <button type="button" class="button primary" :disabled="empty" @click="place">{{ t.placeSignature }}</button>
    </div>
  </div>
</template>

<style scoped>
.pad {
  display: grid;
  gap: 0.5rem;
}

p {
  color: var(--muted);
}

canvas {
  width: 100%;
  max-width: 28rem;
  border: 1px solid var(--field-line);
  border-radius: var(--radius);
  background: #fff;
  /* A contrast theme would make the background as dark as the ink. */
  forced-color-adjust: none;
  cursor: crosshair;
  touch-action: none;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}
</style>
