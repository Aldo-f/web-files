<script setup lang="ts">
import { onMounted, useTemplateRef, watch } from 'vue'
import type { Point, Size } from '@/lib/crop'
import { type Drag, followDrag } from '@/lib/drag'
import { drawMark, type Mark } from '@/lib/marks'

/** Shows a text or arrow before it is applied, drawn in the same way as on the picture. */
const props = defineProps<{
  mark: Mark | null
  picture: Size
  shown: { left: number; top: number; scale: number; width: number; height: number }
}>()
/** Places are in pixels of the picture. */
const emit = defineEmits<{ start: [at: Point]; move: [to: Point] }>()

const layer = useTemplateRef('layer')

function draw() {
  const canvas = layer.value
  const context = canvas?.getContext('2d')
  if (!canvas || !context) return
  const { left, top, scale, width, height } = props.shown
  const sharpness = window.devicePixelRatio || 1
  canvas.width = Math.round(width * sharpness)
  canvas.height = Math.round(height * sharpness)
  if (!props.mark) return
  context.setTransform(scale * sharpness, 0, 0, scale * sharpness, left * sharpness, top * sharpness)
  // What sticks out of the picture isn't saved.
  context.beginPath()
  context.rect(0, 0, props.picture.width, props.picture.height)
  context.clip()
  drawMark(context, props.mark)
}

onMounted(draw)
watch(props, draw, { deep: true, flush: 'post' })

function drag(event: PointerEvent): Drag {
  const bounds = layer.value!.getBoundingClientRect()
  const { left, top, scale } = props.shown
  const point = ({ clientX, clientY }: PointerEvent): Point => ({
    x: (clientX - bounds.left - left) / scale,
    y: (clientY - bounds.top - top) / scale,
  })
  emit('start', point(event))
  return { move: (moved) => emit('move', point(moved)) }
}
</script>

<template>
  <canvas ref="layer" class="marks" aria-hidden="true" @pointerdown.prevent="followDrag($event, () => drag($event))"></canvas>
</template>

<style scoped>
.marks {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  /* The picture has to show through, and not the pattern behind transparent pictures. */
  background: none;
  cursor: crosshair;
  touch-action: none;
}
</style>
