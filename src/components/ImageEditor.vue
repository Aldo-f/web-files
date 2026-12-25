<script setup lang="ts">
import { Crop, EyeOff, ListRestart, MapPin, MoveUpRight, RotateCcw, RotateCw, Ruler, Save, Type, Undo2 } from '@lucide/vue'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, useTemplateRef } from 'vue'
import { useAnnouncement } from '@/composables/useAnnouncement'
import { keepMiddle } from '@/composables/useZoom'
import { t } from '@/i18n'
import { canWrite } from '@/lib/convert'
import { type Area, keepInside as keepAreaInside, limit, type Point, shapeInside } from '@/lib/crop'
import { followDrag } from '@/lib/drag'
import { giveFocus } from '@/lib/focus'
import { copyDetails, turnPhoto } from '@/lib/photoDetails'
import { drawMark, type Mark, sizeOfText } from '@/lib/marks'
import { formatDate } from '@/lib/names'
import { type PictureDetails, readPictureDetails, removePictureDetails } from '@/lib/pictureDetails'
import { isShortcut } from '@/lib/shortcut'
import { showName } from '@/lib/showName'
import MarkLayer from './MarkLayer.vue'
import PictureFrame from './PictureFrame.vue'
import ToolButton from './ToolButton.vue'
import UnsavedText from './UnsavedText.vue'
import ZoomBar from './ZoomBar.vue'

/** Formats the browser can write. GIF and vector images would lose what makes them special. */
const EDITABLE = new Set(['image/jpeg', 'image/png', 'image/webp'])
const QUALITY = 0.92
const MAX_SIDE = 16_384

const SHAPES = ['free', 'original', 'square', '3:4', '4:3', '16:9', 'passport'] as const
type Shape = (typeof SHAPES)[number]
const RATIOS: Record<Exclude<Shape, 'free' | 'original'>, number> = {
  square: 1,
  '3:4': 3 / 4,
  '4:3': 4 / 3,
  '16:9': 16 / 9,
  passport: 35 / 45,
}

type Tool = 'crop' | 'resize' | 'cover' | 'text' | 'arrow'
const SIDES = ['left', 'top', 'width', 'height'] as const
const ARROW_SIDES = ['fromLeft', 'fromTop', 'toLeft', 'toTop'] as const
const MIN_TEXT = 8

const props = defineProps<{ name: string; url: string; file: File; mime: string; animated?: boolean; changed: boolean; saving: boolean }>()
const emit = defineEmits<{ change: [changed: boolean]; save: []; failed: []; step: [way: 'previous' | 'next'] }>()

/** Why the tools are left out, when a person could expect them. */
const obstacle = computed(() => {
  if (props.animated) return t.value.animatedImage
  return canWrite(props.mime) ? null : t.value.webpNotWritable
})

const { announcement, announce } = useAnnouncement()
const image = useTemplateRef('image')
const canvas = useTemplateRef('canvas')
const stage = useTemplateRef('stage')
const undoButton = useTemplateRef('undoButton')
const wordsField = useTemplateRef('wordsField')
/** The browser knows the size before it has read the whole picture. Drawing it then gives an empty one. */
const isLoaded = ref(false)
const problem = ref(false)

/** One change, made again from the original when a later one is undone. */
interface Step {
  width: number
  height: number
  draw: (context: CanvasRenderingContext2D, source: CanvasImageSource) => void
  /** Quarter turns to the right, or null when this changes the photo in another way. */
  turned?: number
  covers?: boolean
}
const steps = shallowRef<Step[]>([])
const edited = computed(() => steps.value.length > 0)
/** What the picture tells about where, when and with what it was made. */
const details = shallowRef<PictureDetails | null>(null)
/** Whether the details are left out when the picture is saved. */
const isCleared = ref(false)
/** The details can hold a small copy of the picture, or say what was covered. */
const leavesDetails = computed(() => !isCleared.value && !steps.value.some(({ covers }) => covers))
const tool = ref<Tool | null>(null)
/** An empty number field gives an empty text, which counts as 0. */
type Typed = number | ''
const size = reactive<Record<'width' | 'height', Typed>>({ width: 0, height: 0 })
const area = reactive<Record<'left' | 'top' | 'width' | 'height', Typed>>({ left: 0, top: 0, width: 0, height: 0 })
const text = reactive<{ words: string } & Record<'left' | 'top' | 'size', Typed>>({ words: '', left: 0, top: 0, size: 0 })
const arrow = reactive<Record<(typeof ARROW_SIDES)[number], Typed>>({ fromLeft: 0, fromTop: 0, toLeft: 0, toTop: 0 })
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

/** Null when the browser can't make a picture of this size. */
function render({ width, height, draw }: Step, source: CanvasImageSource): HTMLCanvasElement | null {
  const next = document.createElement('canvas')
  next.width = width
  next.height = height
  const context = next.getContext('2d')
  if (!context || width > MAX_SIDE || height > MAX_SIDE) return null
  context.imageSmoothingQuality = 'high'
  draw(context, source)
  return next
}

function show(next: HTMLCanvasElement) {
  const view = canvas.value!
  view.width = next.width
  view.height = next.height
  view.getContext('2d')!.drawImage(next, 0, 0)
}

/** Changes the picture, and tells what was done. Some tools stay open, to be used again. */
function change(step: Step, done: string, staysOpen = false) {
  const next = render(step, picture())
  problem.value = !next
  if (!next) return
  show(next)
  steps.value = [...steps.value, step]
  const used = tool.value
  tool.value = null
  if (staysOpen && used) open(used)
  if (used) giveFocus(() => (used === 'text' ? wordsField.value : toolButtons[used]) ?? null)
  emit('change', true)
  announce(done)
}

function rotate(direction: 1 | -1) {
  const { width, height } = naturalSize()
  const draw: Step['draw'] = (context, source) => {
    context.translate(height / 2, width / 2)
    context.rotate((direction * Math.PI) / 2)
    context.drawImage(source, -width / 2, -height / 2)
  }
  change({ width: height, height: width, draw, turned: direction }, t.value.imageTurned(direction > 0))
}

function undoStep() {
  const left = steps.value.slice(0, -1)
  if (!left.length) {
    if (!isCleared.value) return startOver()
  } else {
    let source: CanvasImageSource = image.value!
    for (const step of left) source = render(step, source) ?? source
    show(source as HTMLCanvasElement)
  }
  steps.value = left
  problem.value = false
  tool.value = null
  giveFocus(() => (left.length ? undoButton.value?.$el : toolButtons.crop) ?? null)
  announce(t.value.lastChangeUndone)
}

function undoWithKeys(event: KeyboardEvent) {
  const isTyping = (event.target as HTMLElement).closest('input, select')
  if (!edited.value || isTyping || event.shiftKey || !isShortcut(event, 'z')) return
  event.preventDefault()
  undoStep()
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

// --- Zoom ----------------------------------------------------------------

/** 1 is one pixel of the picture for each pixel of the page. Null shows the whole picture. */
const zoom = ref<number | null>(null)
/** These draw over the whole picture. */
const isDrawing = computed(() => tool.value !== null && tool.value !== 'resize')
const usedZoom = computed(() => (isDrawing.value ? null : zoom.value))
const pictureStyle = computed(() => {
  if (usedZoom.value === null) return undefined
  // Also read when the picture changes.
  void steps.value
  return { width: `${naturalSize().width * usedZoom.value}px`, maxWidth: 'none', maxHeight: 'none' }
})

async function setZoom(next: number | null) {
  await keepMiddle(stage.value, () => (zoom.value = next))
  measure()
}

/** Touch screens and the arrow keys scroll by themselves. */
function startPan(event: PointerEvent) {
  const view = stage.value!
  if (usedZoom.value === null || event.pointerType === 'touch') return
  const { scrollLeft, scrollTop } = view
  followDrag(event, () => ({
    move({ clientX, clientY }) {
      view.scrollLeft = scrollLeft + event.clientX - clientX
      view.scrollTop = scrollTop + event.clientY - clientY
    },
  }))
}

/** To another picture, unless the arrow keys are needed to look around in this one. */
function stepWithArrows(event: KeyboardEvent) {
  const { key, target, shiftKey, ctrlKey, altKey, metaKey } = event
  if (target !== stage.value || usedZoom.value !== null || shiftKey || ctrlKey || altKey || metaKey) return
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return
  event.preventDefault()
  emit('step', key === 'ArrowLeft' ? 'previous' : 'next')
}

function ready() {
  isLoaded.value = true
  measure()
}

const toolButtons: Partial<Record<Tool, HTMLButtonElement>> = {}
function keepButton(name: Tool, button: unknown) {
  if (button) toolButtons[name] = (button as InstanceType<typeof ToolButton>).$el
}
const TOOLS = computed(() => [
  { name: 'crop' as const, label: t.value.crop, icon: Crop },
  { name: 'resize' as const, label: t.value.resize, icon: Ruler },
  { name: 'cover' as const, label: t.value.coverPart, icon: EyeOff },
  { name: 'text' as const, label: t.value.addText, icon: Type },
  { name: 'arrow' as const, label: t.value.addArrow, icon: MoveUpRight },
])

function open(next: Tool) {
  tool.value = tool.value === next ? null : next
  const { width, height } = naturalSize()
  Object.assign(size, { width, height })
  shape.value = 'free'
  chosen = { left: 0, top: 0, width, height }
  Object.assign(area, chosen)
  const letters = Math.max(MIN_TEXT, Math.round(Math.max(width, height) / 20))
  Object.assign(text, { words: '', left: Math.round(width / 20), top: Math.round((height - letters) / 2), size: letters })
  Object.assign(arrow, { fromLeft: 0, fromTop: 0, toLeft: 0, toTop: 0 })
  measure()
}

async function openTool(next: Tool) {
  open(next)
  if (tool.value !== 'text') return
  await nextTick()
  wordsField.value?.focus()
}

/** Keeps the other side in proportion. An empty field says nothing about it. */
function keepRatio(from: 'width' | 'height') {
  if (!size[from]) return
  const { width, height } = naturalSize()
  if (from === 'width') size.height = Math.max(1, Math.round((Number(size.width) * height) / width))
  else size.width = Math.max(1, Math.round((Number(size.height) * width) / height))
}

function applySize() {
  const [width, height] = [Math.round(Number(size.width)), Math.round(Number(size.height))]
  change({ width, height, draw: (context, source) => context.drawImage(source, 0, 0, width, height) }, t.value.imageResized(width, height))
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

function setArea(next: Area) {
  chosen = next
  Object.assign(area, next)
}

const applyShape = () => Object.assign(area, shapeInside(chosen, ratio()))

function applyCrop() {
  const { left, top, width, height } = keepInside()
  const draw: Step['draw'] = (context, source) => context.drawImage(source, left, top, width, height, 0, 0, width, height)
  change({ width, height, draw }, t.value.imageCropped(width, height))
}

function applyCover() {
  if (isWhole.value) return
  const { left, top, width, height } = keepInside()
  const draw: Step['draw'] = (context, source) => {
    context.drawImage(source, 0, 0)
    // One solid color. What was under a blur can sometimes be read again.
    context.fillStyle = '#000'
    context.fillRect(left, top, width, height)
  }
  change({ ...naturalSize(), draw, covers: true }, t.value.partCovered(width, height), true)
}

// --- Text and arrows -----------------------------------------------------

/** What is being made, or null when there is nothing to see yet. */
const mark = computed<Mark | null>(() => {
  if (tool.value === 'text' && text.words.trim()) {
    const at = { x: Number(text.left), y: Number(text.top) }
    return { kind: 'text', words: text.words.trim(), at, size: Math.max(MIN_TEXT, Number(text.size)) }
  }
  const from = { x: Number(arrow.fromLeft), y: Number(arrow.fromTop) }
  const to = { x: Number(arrow.toLeft), y: Number(arrow.toTop) }
  if (tool.value !== 'arrow' || (from.x === to.x && from.y === to.y)) return null
  const { width, height } = naturalSize()
  return { kind: 'arrow', from, to, thickness: Math.max(3, Math.round(Math.max(width, height) / 120)) }
})

function applyMark() {
  if (tool.value === 'text') keepTextInside()
  const drawn = mark.value
  if (!drawn) return
  const draw: Step['draw'] = (context, source) => {
    context.drawImage(source, 0, 0)
    drawMark(context, drawn)
  }
  change({ ...naturalSize(), draw }, drawn.kind === 'text' ? t.value.textAdded : t.value.arrowAdded, true)
}

const insidePicture = ({ x, y }: Point): Point => {
  const { width, height } = naturalSize()
  return { x: Math.round(limit(x, 0, width)), y: Math.round(limit(y, 0, height)) }
}

function keepArrowInside() {
  const [from, to] = [
    insidePicture({ x: Number(arrow.fromLeft), y: Number(arrow.fromTop) }),
    insidePicture({ x: Number(arrow.toLeft), y: Number(arrow.toTop) }),
  ]
  Object.assign(arrow, { fromLeft: from.x, fromTop: from.y, toLeft: to.x, toTop: to.y })
}

const wordsSize = () => sizeOfText(canvas.value!.getContext('2d')!, text.words.trim(), Number(text.size))

/** Keeps the whole text in the picture when it fits. */
function keepTextInside() {
  const { width, height } = naturalSize()
  text.size = Math.round(limit(Number(text.size), MIN_TEXT, height))
  const words = wordsSize()
  text.left = Math.round(limit(Number(text.left), 0, width - words.width))
  text.top = Math.round(limit(Number(text.top), 0, height - words.height))
}

/** From the pointer to the corner of the text, so it doesn't jump when it is taken. */
let grabbed: Point = { x: 0, y: 0 }

function startMark(at: Point) {
  if (tool.value === 'arrow') {
    const { x, y } = insidePicture(at)
    Object.assign(arrow, { fromLeft: x, fromTop: y, toLeft: x, toTop: y })
    return
  }
  const { width, height } = wordsSize()
  const corner = { x: Number(text.left) - at.x, y: Number(text.top) - at.y }
  const isOnText = corner.x <= 0 && corner.x >= -width && corner.y <= 0 && corner.y >= -height
  grabbed = isOnText ? corner : { x: -width / 2, y: -height / 2 }
  moveMark(at)
}

function moveMark(to: Point) {
  if (tool.value === 'arrow') {
    const { x, y } = insidePicture(to)
    Object.assign(arrow, { toLeft: x, toTop: y })
  } else {
    Object.assign(text, { left: to.x + grabbed.x, top: to.y + grabbed.y })
    keepTextInside()
  }
}

const isWhole = computed(() => {
  const { width, height } = naturalSize()
  return area.width === width && area.height === height
})

function startOver() {
  steps.value = []
  isCleared.value = false
  problem.value = false
  tool.value = null
  giveFocus(() => toolButtons.crop ?? null)
  emit('change', false)
}

/** Something that is on screen, but isn't applied yet. */
const isPending = computed(() => {
  if (!tool.value) return false
  if (tool.value === 'text' || tool.value === 'arrow') return mark.value !== null
  const { width, height } = naturalSize()
  const wanted = tool.value === 'resize' ? size : area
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
    const count = steps.value.length
    if (tool.value === 'crop') applyCrop()
    else if (tool.value === 'resize') applySize()
    else if (tool.value === 'cover') applyCover()
    else applyMark()
    if (steps.value.length === count) {
      problem.value = true
      return null
    }
  }
  const isJpg = props.mime === 'image/jpeg'
  const read = isJpg || !edited.value ? await readOriginal() : null
  const original = read && !leavesDetails.value ? removePictureDetails(read) : read
  if (!edited.value) {
    problem.value = !original
    return original && new File([original], props.name, { type: props.mime })
  }
  const isOnlyTurned = steps.value.every(({ turned }) => turned)
  const turns = steps.value.reduce((sum, { turned = 0 }) => sum + turned, 0)
  const turned = isJpg && original && isOnlyTurned && turnPhoto(original, turns)
  if (turned) return new File([turned], props.name, { type: props.mime })
  const blob = await new Promise<Blob | null>((resolve) => canvas.value!.toBlob(resolve, props.mime, QUALITY))
  // The browser falls back to PNG for formats it can't write.
  if (blob?.type === props.mime) {
    const contents = isJpg && original && leavesDetails.value ? copyDetails(original, new Uint8Array(await blob.arrayBuffer())) : blob
    return new File([contents], props.name, { type: props.mime })
  }
  problem.value = true
  return null
}

defineExpose({ makeFile, focusPicture: () => stage.value?.focus() })

const observer = new ResizeObserver(measure)
onMounted(() => observer.observe(stage.value!))
onBeforeUnmount(() => observer.disconnect())
</script>

<template>
  <div class="editor" @keydown="undoWithKeys">
    <p class="visually-hidden" role="status">{{ announcement }}</p>
    <div ref="stage" class="stage" :class="{ zoomed: usedZoom !== null }" tabindex="0" role="group" :aria-label="t.pictureView" @keydown="stepWithArrows" @pointerdown="startPan">
      <img v-show="!edited" ref="image" draggable="false" :style="pictureStyle" data-print translate="no" :src="url" :alt="showName(name)" @load="ready" @error="emit('failed')" />
      <canvas v-show="edited" ref="canvas" :style="pictureStyle" data-print translate="no" role="img" :aria-label="showName(name)"></canvas>
      <PictureFrame
        v-if="tool === 'crop' || tool === 'cover'"
        :area="typedArea()"
        :picture="naturalSize()"
        :shown="shown"
        :ratio="ratio()"
        :covers="tool === 'cover'"
        @change="setArea"
      />
      <MarkLayer v-else-if="tool === 'text' || tool === 'arrow'" :mark="mark" :picture="naturalSize()" :shown="shown" @start="startMark" @move="moveMark" />
    </div>

    <!-- Drawing needs the whole picture, and all the room there is. -->
    <ZoomBar v-if="isLoaded && !isDrawing" :zoom="zoom ?? shown.scale" :min="0.1" :fits="zoom === null" @change="setZoom" />

    <div v-if="details" class="details" :class="{ location: details.hasLocation && leavesDetails }">
      <MapPin v-if="details.hasLocation && leavesDetails" aria-hidden="true" />
      <p role="status">{{ leavesDetails ? detailTexts : t.detailsLeaving }}</p>
      <button v-if="leavesDetails" type="button" class="button" @click="clearDetails">{{ t.removeDetails }}</button>
    </div>

    <p v-if="obstacle" class="note">{{ obstacle }}</p>
    <template v-if="EDITABLE.has(mime) && (!obstacle || isCleared)">
      <form v-if="tool === 'crop' || tool === 'cover'" class="numbers" @submit.prevent="tool === 'crop' ? applyCrop() : applyCover()">
        <p>{{ tool === 'crop' ? t.cropHelp : t.coverHelp }}</p>
        <label v-if="tool === 'crop'" class="wide">
          {{ t.shape }}
          <select v-model="shape" class="field" @change="applyShape">
            <option v-for="name in SHAPES" :key="name" :value="name">{{ t.shapeName(name) }}</option>
          </select>
        </label>
        <label v-for="side in SIDES" :key="side">
          {{ t[side] }}
          <input v-model.number="area[side]" class="field" type="number" min="0" @change="keepInside(side)" />
        </label>
        <button class="button" :disabled="tool === 'cover' && isWhole">{{ tool === 'crop' ? t.apply : t.coverThis }}</button>
      </form>
      <form v-else-if="tool === 'resize'" class="numbers" @submit.prevent="applySize">
        <label v-for="side in ['width', 'height'] as const" :key="side">
          {{ t[side] }}
          <input v-model.number="size[side]" class="field" type="number" min="1" :max="MAX_SIDE" required @input="keepRatio(side)" />
        </label>
        <button class="button">{{ t.apply }}</button>
      </form>
      <form v-else-if="tool === 'text'" class="numbers" @submit.prevent="applyMark">
        <p>{{ t.textHelp }}</p>
        <label class="wide">
          {{ t.textToAdd }}
          <input ref="wordsField" v-model="text.words" class="field" autocomplete="off" maxlength="200" />
        </label>
        <label v-for="side in ['left', 'top', 'size'] as const" :key="side">
          {{ side === 'size' ? t.letterSize : t[side] }}
          <input v-model.number="text[side]" class="field" type="number" min="0" @change="keepTextInside" />
        </label>
        <button class="button" :disabled="!mark">{{ t.addText }}</button>
      </form>
      <form v-else-if="tool === 'arrow'" class="numbers" @submit.prevent="applyMark">
        <p>{{ t.arrowHelp }}</p>
        <label v-for="side in ARROW_SIDES" :key="side">
          {{ t.arrowSides[side] }}
          <input v-model.number="arrow[side]" class="field" type="number" min="0" @change="keepArrowInside" />
        </label>
        <button class="button" :disabled="!mark">{{ t.addArrow }}</button>
      </form>
      <p v-if="problem" class="problem" role="alert">{{ t.imageFailed }}</p>

      <footer>
        <template v-if="!obstacle">
          <ToolButton :icon="RotateCcw" :label="t.toolLabels.rotateLeft" :help="t.rotateLeft" :disabled="!isLoaded" @click="rotate(-1)" />
          <ToolButton :icon="RotateCw" :label="t.toolLabels.rotateRight" :help="t.rotateRight" :disabled="!isLoaded" @click="rotate(1)" />
          <ToolButton
            v-for="{ name: id, label, icon } in TOOLS"
            :key="id"
            :ref="(button) => keepButton(id, button)"
            :icon="icon"
            :label="label"
            :aria-pressed="tool === id"
            :disabled="!isLoaded"
            @click="openTool(id)"
          />
          <ToolButton ref="undoButton" :icon="Undo2" :label="t.undo" :help="t.undoLastChange" :disabled="!edited" @click="undoStep" />
        </template>
        <ToolButton :icon="ListRestart" :label="t.toolLabels.startOver" :help="t.startOver" :disabled="!edited && !isCleared" @click="startOver" />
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

.zoomed {
  overflow: auto;
  place-items: safe center;
  cursor: grab;
}

img,
canvas {
  max-width: 100%;
  max-height: 100%;
  background: var(--transparent);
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

.numbers .wide {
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
