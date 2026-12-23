<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, shallowRef, useTemplateRef } from 'vue'
import { followDrag, type Drag } from '@/lib/drag'
import { handlePlace, handleSide, TARGET, type HandleSide } from '@/lib/handlePlace'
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

/** Makes the stamp larger or smaller. The side with the handle moves, and the other side stays. */
function resize(original: Stamp, factor: number, side?: HandleSide) {
  const before = resizing.value?.size ?? itemSize
  const place = (real: number) => ({
    x: side?.right === false ? clamp(original.x + (before.width * (1 - real)) / layerSize.width, 0, EDGE) : original.x,
    y: side?.below === false ? clamp(original.y + (before.height * (1 - real)) / layerSize.height, 0, EDGE) : original.y,
  })
  if (original.kind === 'text') {
    const size = clamp(Math.round(original.size * factor * 2) / 2, MIN_SIZE, MAX_SIZE)
    emit('change', { ...original, ...place(size / original.size), size })
  } else {
    const width = clamp(original.width * factor, MIN_WIDTH, 1)
    emit('change', { ...original, ...place(width / original.width), width })
  }
}

// --- The handle ----------------------------------------------------------

const layerSize = reactive({ width: 0, height: 0 })
const itemSize = reactive({ width: 0, height: 0 })
/** While resizing, the handle stays at the same side. */
const resizing = shallowRef<{ side: HandleSide; size: { width: number; height: number } } | null>(null)

const itemBox = computed(() => ({ x: props.stamp.x * layerSize.width, y: props.stamp.y * layerSize.height, ...itemSize }))
const side = computed(() => resizing.value?.side ?? handleSide(itemBox.value, layerSize))
const handleStyle = computed(() => {
  const { x, y } = handlePlace(itemBox.value, side.value, layerSize)
  const isDiagonal = (side.value.right === side.value.below) !== onItsSide.value
  return {
    left: `${x - itemBox.value.x}px`,
    top: `${y - itemBox.value.y}px`,
    width: `${TARGET}px`,
    height: `${TARGET}px`,
    cursor: isDiagonal ? 'nwse-resize' : 'nesw-resize',
  }
})

const observer = new ResizeObserver(() => {
  if (!layer.value || !item.value) return
  Object.assign(layerSize, { width: layer.value.offsetWidth, height: layer.value.offsetHeight })
  Object.assign(itemSize, { width: item.value.offsetWidth, height: item.value.offsetHeight })
})
onMounted(() => {
  if (!props.editable) return
  observer.observe(layer.value!)
  observer.observe(item.value!)
})
onBeforeUnmount(() => observer.disconnect())

/** Follows the pointer. Distances are measured along the stamp, also when it is turned. */
function follow(event: PointerEvent, move: (right: number, down: number) => void): Drag {
  const angle = (-turned.value * Math.PI) / 2
  const track = ({ clientX, clientY }: PointerEvent) => {
    const [x, y] = [clientX - event.clientX, clientY - event.clientY]
    move(x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle))
  }
  return { move: track }
}

function startMove(event: PointerEvent) {
  emit('activate')
  const { x, y } = props.stamp
  const { offsetWidth, offsetHeight } = layer.value!
  return follow(event, (right, down) => moveTo(x + right / offsetWidth, y + down / offsetHeight))
}

function startResize(event: PointerEvent) {
  const original = props.stamp
  const start = { side: side.value, size: { ...itemSize } }
  const { width } = start.size
  const outward = start.side.right ? 1 : -1
  resizing.value = start
  const { move } = follow(event, (right) => resize(original, Math.max(0, (width + right * outward) / width), start.side))
  return { move, end: () => (resizing.value = null) }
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

/** Puts the middle of the stamp at a place on the screen. */
function moveMiddleTo(clientX: number, clientY: number) {
  // The box on the screen is turned, but its middle is the same.
  const { left, top, width, height } = layer.value!.getBoundingClientRect()
  const angle = (-turned.value * Math.PI) / 2
  const [x, y] = [clientX - left - width / 2, clientY - top - height / 2]
  const right = x * Math.cos(angle) - y * Math.sin(angle) - itemSize.width / 2
  const down = x * Math.sin(angle) + y * Math.cos(angle) - itemSize.height / 2
  moveTo(right / layerSize.width + 0.5, down / layerSize.height + 0.5)
}

defineExpose({ item, scale: (factor: number) => resize(props.stamp, factor), moveMiddleTo })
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
      @pointerdown="editable && followDrag($event, () => startMove($event))"
      @focus="editable && emit('activate')"
      @keydown="editable && press($event)"
    >
      <template v-if="stamp.kind === 'text'">{{ stamp.text || '\u00a0' }}</template>
      <img v-else :src="stamp.image" alt="" draggable="false" />
      <span v-if="editable && active" class="handle" :style="handleStyle" @pointerdown.stop.prevent="followDrag($event, () => startResize($event))"></span>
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

/* Small text can be grabbed around it too. */
.editable::before {
  position: absolute;
  inset: min(0px, (100% - 24px) / 2);
  content: '';
}

img {
  display: block;
  width: 100%;
  height: 100%;
}

.handle {
  position: absolute;
  touch-action: none;
}

.handle::before {
  position: absolute;
  inset: 3px;
  border: 2px solid #fff;
  border-radius: 50%;
  background: #14624f;
  content: '';
}
</style>
