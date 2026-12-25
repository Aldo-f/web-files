<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { type Area, type Grip, keepInside, limit, moveArea, type Point, type Ratio, type Size, stretchArea } from '@/lib/crop'
import { type Drag, followDrag } from '@/lib/drag'

/** Width of a handle on screen, large enough for a finger. */
const HANDLE = 28
const SIDES = [-1, 0, 1] as const
const GRIPS: Grip[] = SIDES.flatMap((y) => SIDES.map((x) => ({ x, y }))).filter(({ x, y }) => x !== 0 || y !== 0)

const props = defineProps<{
  area: Area
  picture: Size
  /** Where the picture is on screen, and the room around it. */
  shown: { left: number; top: number; scale: number; width: number; height: number }
  ratio: Ratio
  /** Shows what gets covered, and not what gets cut off. Nothing shows until a part is chosen. */
  covers?: boolean
}>()
const emit = defineEmits<{ change: [area: Area] }>()

const layer = useTemplateRef('layer')
const isWhole = computed(() => props.area.width === props.picture.width && props.area.height === props.picture.height)

/** Drags a handle, moves the frame from inside, or starts a new frame. */
function drag(event: PointerEvent): Drag {
  const { picture, shown } = props
  const bounds = layer.value!.getBoundingClientRect()
  const point = ({ clientX, clientY }: PointerEvent): Point => ({
    x: (clientX - bounds.left - shown.left) / shown.scale,
    y: (clientY - bounds.top - shown.top) / shown.scale,
  })
  const inside = ({ x, y }: Point): Point => ({ x: limit(x, 0, picture.width), y: limit(y, 0, picture.height) })
  const from = point(event)
  const { grip: index, move: moves } = (event.target as HTMLElement).dataset
  const current = keepInside(props.area, picture, props.ratio)
  if (moves !== undefined) {
    const move = (moved: PointerEvent) => {
      const { x, y } = point(moved)
      emit('change', moveArea(current, { x: x - from.x, y: y - from.y }, picture))
    }
    return { move }
  }
  let grip: Grip = { x: 1, y: 1 }
  let start: Area = { left: Math.round(inside(from).x), top: Math.round(inside(from).y), width: 0, height: 0 }
  /** From the pointer to the side itself, so the frame doesn't jump when it is taken next to it. */
  let offset: Point = { x: 0, y: 0 }
  if (index !== undefined) {
    grip = GRIPS[Number(index)]!
    start = current
    offset = {
      x: start.left + (grip.x === 1 ? start.width : 0) - from.x,
      y: start.top + (grip.y === 1 ? start.height : 0) - from.y,
    }
  }
  const move = (moved: PointerEvent) => {
    const { x, y } = point(moved)
    emit('change', stretchArea(start, grip, inside({ x: x + offset.x, y: y + offset.y }), picture, props.ratio))
  }
  return { move }
}

/** Where the handles are in one direction. Around a small frame they stay apart, and at the edge they stay whole. */
function handlePlaces(start: number, length: number, total: number) {
  const middle = start + length / 2
  const half = Math.max(length / 2, HANDLE)
  const first = limit(middle - half, HANDLE / 2, total - HANDLE * 2.5)
  const last = limit(middle + half, first + HANDLE * 2, total - HANDLE / 2)
  return [first, (first + last) / 2, last] as const
}

const frame = computed(() => {
  const { area, shown } = props
  return {
    left: shown.left + area.left * shown.scale,
    top: shown.top + area.top * shown.scale,
    width: area.width * shown.scale,
    height: area.height * shown.scale,
  }
})
const handles = computed(() => ({
  x: handlePlaces(frame.value.left, frame.value.width, props.shown.width),
  y: handlePlaces(frame.value.top, frame.value.height, props.shown.height),
}))
const inPixels = ({ left, top, width, height }: Area) =>
  ({ left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` })

/** The part between the handles, where the frame can be moved. A small frame has to be moved from around it. */
const movable = computed(() => {
  const { left, top, width, height } = frame.value
  const { x, y } = handles.value
  const [from, to] = [Math.min(left, x[0]), Math.min(top, y[0])]
  return { left: from, top: to, width: Math.max(left + width, x[2]) - from, height: Math.max(top + height, y[2]) - to }
})
const handleArea = ({ x, y }: Grip): Area => ({
  left: handles.value.x[x + 1]! - HANDLE / 2,
  top: handles.value.y[y + 1]! - HANDLE / 2,
  width: HANDLE,
  height: HANDLE,
})
const cursorOf = ({ x, y }: Grip) => {
  if (x === 0) return 'ns-resize'
  if (y === 0) return 'ew-resize'
  return x === y ? 'nwse-resize' : 'nesw-resize'
}
</script>

<template>
  <div ref="layer" class="crop" @pointerdown.prevent="followDrag($event, () => drag($event))">
    <template v-if="!covers || !isWhole">
      <div class="frame" :class="{ covers }" :style="inPixels(frame)"></div>
      <div v-if="!isWhole" class="movable" data-move :style="inPixels(movable)"></div>
      <div
        v-for="(grip, index) in GRIPS"
        :key="index"
        class="handle"
        :data-grip="index"
        :style="{ ...inPixels(handleArea(grip)), cursor: cursorOf(grip) }"
      ></div>
    </template>
  </div>
</template>

<style scoped>
.crop {
  /* A contrast theme would take away the shade over what is cut off. */
  forced-color-adjust: none;
  position: absolute;
  inset: 0;
  overflow: hidden;
  cursor: crosshair;
  touch-action: none;
}

.crop div {
  position: absolute;
}

.frame {
  outline: 2px solid #fff;
}

.frame:not(.covers) {
  box-shadow: 0 0 0 200rem rgb(0 0 0 / 0.5);
}

/* Still a little transparent, to see whether everything is under it. */
.covers {
  background: rgb(0 0 0 / 0.75);
  box-shadow: 0 0 0 3px #000;
}

.movable {
  cursor: move;
}

.handle {
  display: grid;
  place-items: center;
}

/* Only the middle of a handle shows. The rest is there to make it easy to hit. */
.handle::before {
  width: 0.75rem;
  height: 0.75rem;
  border: 1px solid #000;
  background: #fff;
  content: '';
}
</style>
