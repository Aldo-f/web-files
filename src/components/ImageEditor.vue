<script setup lang="ts">
import { Crop, RotateCcw, RotateCw, Save, Scaling, Undo2 } from '@lucide/vue'
import { computed, onBeforeUnmount, onMounted, reactive, ref, useTemplateRef } from 'vue'
import { useAnnouncement } from '@/composables/useAnnouncement'
import { t } from '@/i18n'
import { followDrag, type Drag } from '@/lib/drag'
import { giveFocus } from '@/lib/focus'
import { copyDetails, turnPhoto } from '@/lib/photoDetails'
import { showName } from '@/lib/showName'
import UnsavedText from './UnsavedText.vue'

/** Formats the browser can write. GIF and vector images would lose what makes them special. */
const EDITABLE = new Set(['image/jpeg', 'image/png', 'image/webp'])
const QUALITY = 0.92
/** Safari can show WebP, but gives a PNG when it has to write one. */
const canWrite = (mime: string) =>
  mime !== 'image/webp' || document.createElement('canvas').toDataURL(mime).startsWith(`data:${mime}`)
const MAX_SIDE = 16_384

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
const tool = ref<'crop' | 'resize' | null>(null)
/** An empty number field gives an empty text, which counts as 0. */
type Typed = number | ''
const size = reactive<Record<'width' | 'height', Typed>>({ width: 0, height: 0 })
const area = reactive<Record<'left' | 'top' | 'width' | 'height', Typed>>({ left: 0, top: 0, width: 0, height: 0 })
/** Where the picture is on screen, so the crop frame can be drawn over it. */
const shown = reactive({ left: 0, top: 0, scale: 1 })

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
}

function ready() {
  isLoaded.value = true
  measure()
}

function open(next: 'crop' | 'resize') {
  tool.value = tool.value === next ? null : next
  const { width, height } = naturalSize()
  Object.assign(size, { width, height })
  Object.assign(area, { left: 0, top: 0, width, height })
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

const clamp = (value: Typed, low: number, high: number) =>
  Math.round(Math.min(Math.max(value || 0, low), high))

function keepInside() {
  const { width, height } = naturalSize()
  const left = clamp(area.left, 0, width - 1)
  const top = clamp(area.top, 0, height - 1)
  const inside = {
    left,
    top,
    width: clamp(area.width, 1, width - left),
    height: clamp(area.height, 1, height - top),
  }
  Object.assign(area, inside)
  return inside
}

function applyCrop() {
  const { left, top, width, height } = keepInside()
  const source = picture()
  change(width, height, t.value.imageCropped(width, height), (context) =>
    context.drawImage(source, left, top, width, height, 0, 0, width, height),
  )
}

function drag(event: PointerEvent): Drag {
  const bounds = stage.value!.getBoundingClientRect()
  const natural = naturalSize()
  const point = ({ clientX, clientY }: PointerEvent) => ({
    x: clamp((clientX - bounds.left - shown.left) / shown.scale, 0, natural.width),
    y: clamp((clientY - bounds.top - shown.top) / shown.scale, 0, natural.height),
  })
  const start = point(event)
  const move = (moved: PointerEvent) => {
    const end = point(moved)
    area.left = Math.min(start.x, end.x)
    area.top = Math.min(start.y, end.y)
    area.width = Math.abs(start.x - end.x)
    area.height = Math.abs(start.y - end.y)
  }
  return { move, end: keepInside }
}

function startOver() {
  edited.value = false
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
  const original = props.mime === 'image/jpeg' ? await readOriginal() : null
  const turned = original && turns !== null && turnPhoto(original, turns)
  if (turned) return new File([turned], props.name, { type: props.mime })
  const blob = await new Promise<Blob | null>((resolve) => canvas.value!.toBlob(resolve, props.mime, QUALITY))
  // The browser falls back to PNG for formats it can't write.
  if (blob?.type === props.mime) {
    const contents = original ? copyDetails(original, new Uint8Array(await blob.arrayBuffer())) : blob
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
      <img v-show="!edited" ref="image" data-print translate="no" :src="url" :alt="showName(name)" @load="ready" @error="emit('failed')" />
      <canvas v-show="edited" ref="canvas" data-print translate="no" role="img" :aria-label="showName(name)"></canvas>
      <div v-if="tool === 'crop'" class="crop" @pointerdown.prevent="followDrag($event, () => drag($event))">
        <div
          :style="{
            left: `${shown.left + Number(area.left) * shown.scale}px`,
            top: `${shown.top + Number(area.top) * shown.scale}px`,
            width: `${Number(area.width) * shown.scale}px`,
            height: `${Number(area.height) * shown.scale}px`,
          }"
        ></div>
      </div>
    </div>

    <p v-if="obstacle" class="note">{{ obstacle }}</p>
    <template v-else-if="EDITABLE.has(mime)">
      <form v-if="tool === 'crop'" class="numbers" @submit.prevent="applyCrop">
        <p>{{ t.cropHelp }}</p>
        <label v-for="side in ['left', 'top', 'width', 'height'] as const" :key="side">
          {{ t[side] }}
          <input v-model.number="area[side]" class="field" type="number" min="0" @change="keepInside" />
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
        <button type="button" class="icon-button" :title="t.startOver" :aria-label="t.startOver" :disabled="!edited" @click="startOver">
          <Undo2 aria-hidden="true" />
        </button>
        <span class="saving">
          <UnsavedText :shown="changed || isPending" />
          <button type="button" class="button primary" :disabled="!(changed || isPending) || !isPossible || saving" @click="emit('save')">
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
  outline: 2px solid #fff;
  box-shadow: 0 0 0 200rem rgb(0 0 0 / 0.5);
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
