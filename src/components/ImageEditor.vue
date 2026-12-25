<script setup lang="ts">
import { Crop, MapPin, RotateCcw, RotateCw, Save, Scaling, Undo2 } from '@lucide/vue'
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, useTemplateRef } from 'vue'
import { useAnnouncement } from '@/composables/useAnnouncement'
import { t } from '@/i18n'
import { type Area, type Grip, keepInside as keepAreaInside, limit, moveArea, type Point, shapeInside, stretchArea } from '@/lib/crop'
import { followDrag, type Drag } from '@/lib/drag'
import { giveFocus } from '@/lib/focus'
import { copyDetails, turnPhoto } from '@/lib/photoDetails'
import { formatDate } from '@/lib/names'
import { type PictureDetails, readPictureDetails, removePictureDetails } from '@/lib/pictureDetails'
import { showName } from '@/lib/showName'
import UnsavedText from './UnsavedText.vue'

/** Formats the browser can write. GIF and vector images would lose what makes them special. */
const EDITABLE = new Set(['image/jpeg', 'image/png', 'image/webp'])
const QUALITY = 0.92
/** Safari can show WebP, but gives a PNG when it has to write one. */
const canWrite = (mime: string) =>
  mime !== 'image/webp' || document.createElement('canvas').toDataURL(mime).startsWith(`data:${mime}`)
const MAX_SIDE = 16_384
/** Width of a handle of the crop frame on screen, large enough for a finger. */
const HANDLE = 28

const SHAPES = ['free', 'original', 'square', '3:4', '4:3', '16:9', 'passport'] as const
type Shape = (typeof SHAPES)[number]
const RATIOS: Record<Exclude<Shape, 'free' | 'original'>, number> = {
  square: 1,
  '3:4': 3 / 4,
  '4:3': 4 / 3,
  '16:9': 16 / 9,
  passport: 35 / 45,
}
const SIDES = [-1, 0, 1] as const
const GRIPS: Grip[] = SIDES.flatMap((y) => SIDES.map((x) => ({ x, y }))).filter(({ x, y }) => x !== 0 || y !== 0)

const props = defineProps<{ name: string; url: string; file: File; mime: string; animated?: boolean; changed: boolean; saving: boolean }>()
const emit = defineEmits<{ change: [changed: boolean]; save: []; failed: [] }>()

/** Why the tools are left out, when a person could expect them. */
const obstacle = computed(() => {
  if (props.animated) return t.value.animatedImage
  return canWrite(props.mime) ? null : t.value.webpNotWritable
})

const { announcement, announce } = useAnnouncement()
const image = useTemplateRef('image')
const canvas = useTemplateRef('canvas')
const stage = useTemplateRef('stage')
const cropButton = useTemplateRef('cropButton')
const resizeButton = useTemplateRef('resizeButton')
/** The browser knows the size before it has read the whole picture. Drawing it then gives an empty one. */
const isLoaded = ref(false)
const edited = ref(false)
const problem = ref(false)
/** Quarter turns to the right, or null when the photo is changed in another way too. */
let turns: number | null = 0
/** What the picture tells about where, when and with what it was made. */
const details = shallowRef<PictureDetails | null>(null)
/** Whether the details are left out when the picture is saved. */
const isCleared = ref(false)
const tool = ref<'crop' | 'resize' | null>(null)
/** An empty number field gives an empty text, which counts as 0. */
type Typed = number | ''
const size = reactive<Record<'width' | 'height', Typed>>({ width: 0, height: 0 })
const area = reactive<Record<'left' | 'top' | 'width' | 'height', Typed>>({ left: 0, top: 0, width: 0, height: 0 })
const shape = ref<Shape>('free')
/** The last frame that was dragged or typed. A shape is made from this one, so trying a few doesn't make it smaller. */
let chosen: Area = { left: 0, top: 0, width: 1, height: 1 }
/** Where the picture is on screen, so the crop frame can be drawn over it, and the room around it. */
const shown = reactive({ left: 0, top: 0, scale: 1, width: 0, height: 0 })

const picture = () => (edited.value ? canvas.value! : image.value!)
const naturalSize = () =>
  edited.value
    ? { width: canvas.value!.width, height: canvas.value!.height }
    : { width: image.value!.naturalWidth, height: image.value!.naturalHeight }

/** Draws the current picture in a new size, continues with the result, and tells what was done. */
function change(width: number, height: number, done: string, draw: (context: CanvasRenderingContext2D) => void, turned: number | null = null) {
  const next = document.createElement('canvas')
  next.width = width
  next.height = height
  const context = next.getContext('2d')
  if (!context || width > MAX_SIDE || height > MAX_SIDE) {
    problem.value = true
    return
  }
  context.imageSmoothingQuality = 'high'
  draw(context)
  const view = canvas.value!
  view.width = width
  view.height = height
  view.getContext('2d')!.drawImage(next, 0, 0)
  edited.value = true
  turns = turns === null || turned === null ? null : turns + turned
  problem.value = false
  const button = tool.value === 'resize' ? resizeButton : cropButton
  tool.value = null
  giveFocus(() => button.value)
  emit('change', true)
  announce(done)
}

function rotate(direction: 1 | -1) {
  const source = picture()
  const { width, height } = naturalSize()
  change(height, width, t.value.imageTurned(direction > 0), (context) => {
    context.translate(height / 2, width / 2)
    context.rotate((direction * Math.PI) / 2)
    context.drawImage(source, -width / 2, -height / 2)
  }, direction)
}

function measure() {
  if (!stage.value || !image.value) return
  const outer = stage.value.getBoundingClientRect()
  const inner = picture().getBoundingClientRect()
  shown.left = inner.left - outer.left
  shown.top = inner.top - outer.top
  shown.scale = inner.width / naturalSize().width || 1
  shown.width = outer.width
  shown.height = outer.height
}

function ready() {
  isLoaded.value = true
  measure()
}

function open(next: 'crop' | 'resize') {
  tool.value = tool.value === next ? null : next
  const { width, height } = naturalSize()
  Object.assign(size, { width, height })
  shape.value = 'free'
  chosen = { left: 0, top: 0, width, height }
  Object.assign(area, chosen)
  measure()
}

/** Keeps the other side in proportion. An empty field says nothing about it. */
function keepRatio(from: 'width' | 'height') {
  if (!size[from]) return
  const { width, height } = naturalSize()
  if (from === 'width') size.height = Math.max(1, Math.round((Number(size.width) * height) / width))
  else size.width = Math.max(1, Math.round((Number(size.height) * width) / height))
}

function applySize() {
  const source = picture()
  const [width, height] = [Math.round(Number(size.width)), Math.round(Number(size.height))]
  change(width, height, t.value.imageResized(width, height), (context) => context.drawImage(source, 0, 0, width, height))
}

/** Null when every shape is fine. */
function ratio() {
  if (shape.value === 'free') return null
  const { width, height } = naturalSize()
  return shape.value === 'original' ? width / height : RATIOS[shape.value]
}

/** An empty number field counts as 0. */
const typedArea = (): Area => ({
  left: Number(area.left),
  top: Number(area.top),
  width: Number(area.width),
  height: Number(area.height),
})

function keepInside(typed?: keyof Area) {
  chosen = keepAreaInside(typedArea(), naturalSize(), ratio(), typed)
  Object.assign(area, chosen)
  return chosen
}

const applyShape = () => Object.assign(area, shapeInside(chosen, ratio()))

function applyCrop() {
  const { left, top, width, height } = keepInside()
  const source = picture()
  change(width, height, t.value.imageCropped(width, height), (context) =>
    context.drawImage(source, left, top, width, height, 0, 0, width, height),
  )
}

const isWhole = computed(() => {
  const { width, height } = naturalSize()
  return area.width === width && area.height === height
})

/** Drags a handle, moves the frame from inside, or starts a new frame. */
function drag(event: PointerEvent): Drag {
  const bounds = stage.value!.getBoundingClientRect()
  const picture = naturalSize()
  const point = ({ clientX, clientY }: PointerEvent): Point => ({
    x: (clientX - bounds.left - shown.left) / shown.scale,
    y: (clientY - bounds.top - shown.top) / shown.scale,
  })
  const inside = ({ x, y }: Point): Point => ({ x: limit(x, 0, picture.width), y: limit(y, 0, picture.height) })
  const from = point(event)
  const { grip: index, move: moves } = (event.target as HTMLElement).dataset
  const end = () => void keepInside()
  if (moves !== undefined) {
    const start = keepInside()
    const move = (moved: PointerEvent) => {
      const { x, y } = point(moved)
      Object.assign(area, moveArea(start, { x: x - from.x, y: y - from.y }, picture))
    }
    return { move, end }
  }
  let grip: Grip = { x: 1, y: 1 }
  let start: Area = { left: Math.round(inside(from).x), top: Math.round(inside(from).y), width: 0, height: 0 }
  /** From the pointer to the side itself, so the frame doesn't jump when it is taken next to it. */
  let offset: Point = { x: 0, y: 0 }
  if (index !== undefined) {
    grip = GRIPS[Number(index)]!
    start = keepInside()
    offset = {
      x: start.left + (grip.x === 1 ? start.width : 0) - from.x,
      y: start.top + (grip.y === 1 ? start.height : 0) - from.y,
    }
  }
  const move = (moved: PointerEvent) => {
    const { x, y } = point(moved)
    Object.assign(area, stretchArea(start, grip, inside({ x: x + offset.x, y: y + offset.y }), picture, ratio()))
  }
  return { move, end }
}

/** Where the handles are in one direction. Around a small frame they stay apart, and at the edge they stay whole. */
function handlePlaces(start: number, length: number, total: number) {
  const middle = start + length / 2
  const half = Math.max(length / 2, HANDLE)
  const first = limit(middle - half, HANDLE / 2, total - HANDLE * 2.5)
  const last = limit(middle + half, first + HANDLE * 2, total - HANDLE / 2)
  return [first, (first + last) / 2, last] as const
}

const frame = computed(() => ({
  left: shown.left + Number(area.left) * shown.scale,
  top: shown.top + Number(area.top) * shown.scale,
  width: Number(area.width) * shown.scale,
  height: Number(area.height) * shown.scale,
}))
const handles = computed(() => ({
  x: handlePlaces(frame.value.left, frame.value.width, shown.width),
  y: handlePlaces(frame.value.top, frame.value.height, shown.height),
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

function startOver() {
  edited.value = false
  isCleared.value = false
  turns = 0
  problem.value = false
  tool.value = null
  giveFocus(() => cropButton.value)
  emit('change', false)
}

/** A crop frame or size that is on screen, but isn't applied yet. */
const isPending = computed(() => {
  if (!tool.value) return false
  const { width, height } = naturalSize()
  const wanted = tool.value === 'crop' ? area : size
  return wanted.width !== width || wanted.height !== height
})
const isPossible = computed(() => tool.value !== 'resize' || (Number(size.width) >= 1 && Number(size.height) >= 1))

/** Null when another program changed or moved the file. The picture on screen can still be saved. */
const readOriginal = () => props.file.arrayBuffer().then((bytes) => new Uint8Array(bytes), () => null)

readOriginal().then((bytes) => (details.value = bytes && readPictureDetails(bytes)))

const detailTexts = computed(() => {
  const { hasLocation, location, taken, camera } = details.value!
  const place = location && [location.latitude, location.longitude].map((degrees) => degrees.toFixed(5)).join(', ')
  const texts = [hasLocation && t.value.pictureLocation(place), taken && t.value.pictureTaken(formatDate(taken)), camera && t.value.pictureCamera(camera)]
  const known = texts.filter((text) => !!text)
  return known.length ? known.join(' ') : t.value.pictureOther
})

const saveButton = useTemplateRef('saveButton')

function clearDetails() {
  isCleared.value = true
  problem.value = false
  giveFocus(() => saveButton.value)
  emit('change', true)
}

async function makeFile(): Promise<File | null> {
  // What is on screen has to be what is saved.
  if (isPending.value) {
    if (tool.value === 'crop') applyCrop()
    else applySize()
    // It stays open when it can't be applied.
    if (tool.value) {
      problem.value = true
      return null
    }
  }
  const isJpg = props.mime === 'image/jpeg'
  const read = isJpg || isCleared.value ? await readOriginal() : null
  const original = read && isCleared.value ? removePictureDetails(read) : read
  if (!edited.value) {
    problem.value = !original
    return original && new File([original], props.name, { type: props.mime })
  }
  const turned = isJpg && original && turns !== null && turnPhoto(original, turns)
  if (turned) return new File([turned], props.name, { type: props.mime })
  const blob = await new Promise<Blob | null>((resolve) => canvas.value!.toBlob(resolve, props.mime, QUALITY))
  // The browser falls back to PNG for formats it can't write.
  if (blob?.type === props.mime) {
    const contents = isJpg && original && !isCleared.value ? copyDetails(original, new Uint8Array(await blob.arrayBuffer())) : blob
    return new File([contents], props.name, { type: props.mime })
  }
  problem.value = true
  return null
}

defineExpose({ makeFile })

const observer = new ResizeObserver(measure)
onMounted(() => observer.observe(stage.value!))
onBeforeUnmount(() => observer.disconnect())
</script>

<template>
  <div class="editor">
    <p class="visually-hidden" role="status">{{ announcement }}</p>
    <div ref="stage" class="stage">
      <img v-show="!edited" ref="image" translate="no" :src="url" :alt="showName(name)" @load="ready" @error="emit('failed')" />
      <canvas v-show="edited" ref="canvas" translate="no" role="img" :aria-label="showName(name)"></canvas>
      <div v-if="tool === 'crop'" class="crop" @pointerdown.prevent="followDrag($event, () => drag($event))">
        <div class="frame" :style="inPixels(frame)"></div>
        <div v-if="!isWhole" class="movable" data-move :style="inPixels(movable)"></div>
        <div
          v-for="(grip, index) in GRIPS"
          :key="index"
          class="handle"
          :data-grip="index"
          :style="{ ...inPixels(handleArea(grip)), cursor: cursorOf(grip) }"
        ></div>
      </div>
    </div>

    <div v-if="details" class="details" :class="{ location: details.hasLocation && !isCleared }">
      <MapPin v-if="details.hasLocation && !isCleared" aria-hidden="true" />
      <p role="status">{{ isCleared ? t.detailsLeaving : detailTexts }}</p>
      <button v-if="!isCleared" type="button" class="button" @click="clearDetails">{{ t.removeDetails }}</button>
    </div>

    <p v-if="obstacle" class="note">{{ obstacle }}</p>
    <template v-if="EDITABLE.has(mime) && (!obstacle || isCleared)">
      <form v-if="tool === 'crop'" class="numbers" @submit.prevent="applyCrop">
        <p>{{ t.cropHelp }}</p>
        <label class="shape">
          {{ t.shape }}
          <select v-model="shape" class="field" @change="applyShape">
            <option v-for="name in SHAPES" :key="name" :value="name">{{ t.shapeName(name) }}</option>
          </select>
        </label>
        <label v-for="side in ['left', 'top', 'width', 'height'] as const" :key="side">
          {{ t[side] }}
          <input v-model.number="area[side]" class="field" type="number" min="0" @change="keepInside(side)" />
        </label>
        <button class="button">{{ t.apply }}</button>
      </form>
      <form v-else-if="tool === 'resize'" class="numbers" @submit.prevent="applySize">
        <label v-for="side in ['width', 'height'] as const" :key="side">
          {{ t[side] }}
          <input v-model.number="size[side]" class="field" type="number" min="1" :max="MAX_SIDE" required @input="keepRatio(side)" />
        </label>
        <button class="button">{{ t.apply }}</button>
      </form>
      <p v-if="problem" class="problem" role="alert">{{ t.imageFailed }}</p>

      <footer>
        <template v-if="!obstacle">
          <button type="button" class="icon-button" :title="t.rotateLeft" :aria-label="t.rotateLeft" :disabled="!isLoaded" @click="rotate(-1)">
            <RotateCcw aria-hidden="true" />
          </button>
          <button type="button" class="icon-button" :title="t.rotateRight" :aria-label="t.rotateRight" :disabled="!isLoaded" @click="rotate(1)">
            <RotateCw aria-hidden="true" />
          </button>
          <button ref="cropButton" type="button" class="icon-button" :title="t.crop" :aria-label="t.crop" :aria-pressed="tool === 'crop'" :disabled="!isLoaded" @click="open('crop')">
            <Crop aria-hidden="true" />
          </button>
          <button ref="resizeButton" type="button" class="icon-button" :title="t.resize" :aria-label="t.resize" :aria-pressed="tool === 'resize'" :disabled="!isLoaded" @click="open('resize')">
            <Scaling aria-hidden="true" />
          </button>
        </template>
        <button type="button" class="icon-button" :title="t.startOver" :aria-label="t.startOver" :disabled="!edited && !isCleared" @click="startOver">
          <Undo2 aria-hidden="true" />
        </button>
        <span class="saving">
          <UnsavedText :shown="changed || isPending" />
          <button ref="saveButton" type="button" class="button primary" :disabled="!(changed || isPending) || !isPossible || saving" @click="emit('save')">
            <Save aria-hidden="true" />{{ saving ? t.saving : t.save }}
          </button>
        </span>
      </footer>
    </template>
  </div>
</template>

<style scoped>
.editor {
  display: flex;
  flex: 1 0 auto;
  flex-direction: column;
}

.stage {
  position: relative;
  display: grid;
  flex: 1 0 12rem;
  grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  place-items: center;
  min-height: 0;
  margin: 0 1rem 1rem;
}

img,
canvas {
  max-width: 100%;
  max-height: 100%;
  background: var(--transparent);
}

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
  box-shadow: 0 0 0 200rem rgb(0 0 0 / 0.5);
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

.numbers {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.5rem;
  padding: 0 1rem 0.75rem;
}

.numbers p {
  flex-basis: 100%;
  color: var(--muted);
}

.numbers label {
  flex: 1 1 4.5rem;
}

.numbers .shape {
  flex-basis: 100%;
}

.details {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  padding: 0 1rem 0.75rem;
}

.details p {
  flex: 1 1 12rem;
  color: var(--muted);
  overflow-wrap: anywhere;
}

.details.location p {
  color: var(--text);
}

.details svg {
  flex: none;
  width: 1.125rem;
}

.note {
  padding: 0 1rem 0.75rem;
  color: var(--muted);
}

.problem {
  padding: 0 1rem 0.75rem;
  color: var(--danger);
}

footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.125rem;
  padding: 0.625rem 1rem 0.625rem 0.5rem;
  border-block-start: 1px solid var(--line);
}

.saving {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  margin-inline-start: auto;
}

[aria-pressed='true'] {
  background: var(--selected);
  color: var(--text);
}
</style>
