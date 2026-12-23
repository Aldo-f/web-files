<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { LINE_HEIGHT, quarterTurns, type Stamp } from '@/lib/pdf'

const MIN_SIZE = 4
const MAX_SIZE = 200
const MIN_WIDTH = 0.03
const STEP = 0.01
/** Keeps a bit of everything on the page, so it can always be moved back. */
const EDGE = 0.98

/** `size` is the shown page in points. `editable` lets the stamp be moved and resized. */
const props = defineProps<{ stamp: Stamp; turn: number; size: { width: number; height: number }; editable?: boolean; active?: boolean; label?: string }>()
const emit = defineEmits<{ change: [stamp: Stamp]; activate: []; remove: [] }>()
const layer = useTemplateRef('layer')
const item = useTemplateRef('item')

/** The page may have been turned after this was placed. The stamp then turns with it. */
const turned = computed(() => quarterTurns(props.turn - props.stamp.turn))
const onItsSide = computed(() => turned.value % 2 === 1)
const frameWidth = computed(() => (onItsSide.value ? props.size.height : props.size.width))

const layerStyle = computed(() => ({
  width: onItsSide.value ? '100cqh' : '100cqw',
  height: onItsSide.value ? '100cqw' : '100cqh',
  transform: `translate(-50%, -50%) rotate(${turned.value * 90}deg)`,
}))
const itemStyle = computed(() => {
  const { stamp } = props
  const place = { left: `${stamp.x * 100}%`, top: `${stamp.y * 100}%` }
  if (stamp.kind === 'signature') return { ...place, width: `${stamp.width * 100}%`, aspectRatio: 1 / stamp.ratio }
  return { ...place, fontSize: `${(stamp.size / frameWidth.value) * 100}cqw`, lineHeight: LINE_HEIGHT }
})

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high)

function moveTo(x: number, y: number) {
  emit('change', { ...props.stamp, x: clamp(x, 0, EDGE), y: clamp(y, 0, EDGE) })
}

function resize(original: Stamp, factor: number) {
  if (original.kind === 'text') {
    const size = clamp(Math.round(original.size * factor * 2) / 2, MIN_SIZE, MAX_SIZE)
    emit('change', { ...original, size })
  } else emit('change', { ...original, width: clamp(original.width * factor, MIN_WIDTH, 1) })
}

/** Follows the pointer. Distances are measured along the stamp, also when it is turned. */
function follow(event: PointerEvent, move: (right: number, down: number) => void) {
  const target = event.currentTarget as HTMLElement
  const angle = (-turned.value * Math.PI) / 2
  const onMove = ({ clientX, clientY }: PointerEvent) => {
    const [x, y] = [clientX - event.clientX, clientY - event.clientY]
    move(x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle))
  }
  target.setPointerCapture(event.pointerId)
  target.addEventListener('pointermove', onMove)
  target.addEventListener('lostpointercapture', () => target.removeEventListener('pointermove', onMove), { once: true })
}

function startMove(event: PointerEvent) {
  emit('activate')
  const { x, y } = props.stamp
  const { offsetWidth, offsetHeight } = layer.value!
  follow(event, (right, down) => moveTo(x + right / offsetWidth, y + down / offsetHeight))
}

function startResize(event: PointerEvent) {
  const original = props.stamp
  const width = item.value!.offsetWidth
  follow(event, (right) => resize(original, Math.max(0, (width + right) / width)))
}

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-STEP, 0],
  ArrowRight: [STEP, 0],
  ArrowUp: [0, -STEP],
  ArrowDown: [0, STEP],
}

function press(event: KeyboardEvent) {
  const arrow = ARROWS[event.key]
  if (arrow) moveTo(props.stamp.x + arrow[0], props.stamp.y + arrow[1])
  else if (event.key === 'Delete') emit('remove')
  else return
  event.preventDefault()
}

defineExpose({ item, scale: (factor: number) => resize(props.stamp, factor) })
</script>

<template>
  <div ref="layer" class="layer" translate="no" :style="layerStyle">
    <div
      ref="item"
      class="stamp"
      :class="{ editable, active }"
      :style="itemStyle"
      :role="editable ? 'button' : undefined"
      :tabindex="editable ? 0 : undefined"
      :aria-label="editable ? label : undefined"
      :aria-pressed="editable ? !!active : undefined"
      @pointerdown="editable && startMove($event)"
      @focus="editable && emit('activate')"
      @keydown="editable && press($event)"
    >
      <template v-if="stamp.kind === 'text'">{{ stamp.text || '\u00a0' }}</template>
      <img v-else :src="stamp.image" alt="" draggable="false" />
      <span v-if="editable && active" class="handle" @pointerdown.stop.prevent="startResize"></span>
    </div>
  </div>
</template>

<style scoped>
.layer {
  position: absolute;
  top: 50%;
  left: 50%;
  container-type: inline-size;
  pointer-events: none;
}

.stamp {
  position: absolute;
  color: #000;
  /* The saved text uses Helvetica, and Arial has the same letter widths. */
  font-family: Helvetica, Arial, sans-serif;
  tab-size: 4;
  white-space: pre;
}

.editable {
  cursor: move;
  outline: 1px dashed #14624f;
  pointer-events: auto;
  touch-action: none;
  user-select: none;
}

.active {
  outline: 2px solid #14624f;
}

img {
  display: block;
  width: 100%;
  height: 100%;
}

.handle {
  position: absolute;
  right: -0.625rem;
  bottom: -0.625rem;
  width: 1.25rem;
  height: 1.25rem;
  border: 2px solid #fff;
  border-radius: 50%;
  background: #14624f;
  cursor: nwse-resize;
  touch-action: none;
}
</style>
