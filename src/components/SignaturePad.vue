<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { t } from '@/i18n'
import { followDrag, type Drag } from '@/lib/drag'
import { darknessOf, keepInk, lastSignature, type Area, type Pixels } from '@/lib/signature'
import FilePicker from './FilePicker.vue'

const WIDTH = 900
const HEIGHT = 360
const LINE = 7
const MARGIN = 6
const INK = '#10182b'
/** Fonts of Windows, Mac and others that look like handwriting. */
const HANDWRITING = '"Segoe Script", "Snell Roundhand", "Bradley Hand", "Brush Script MT", cursive'
const NAME_SIZE = 160
/** A photo has many more points than a signature needs. */
const MAX_SIDE = 1600

type Way = 'draw' | 'type' | 'picture'
const WAYS = { draw: 'signatureDraw', type: 'signatureType', picture: 'signaturePicture' } as const

const emit = defineEmits<{ place: [image: string, ratio: number]; cancel: [] }>()
const canvas = useTemplateRef('canvas')
const preview = useTemplateRef('preview')
const ways = useTemplateRef('ways')
const way = ref<Way>('draw')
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

// --- A typed name or a picture -------------------------------------------

const ROOM = { width: WIDTH - LINE - 2 * MARGIN, height: HEIGHT - LINE - 2 * MARGIN }

const name = ref('')
/** Where the signature is on the preview. Null when there is nothing to place. */
const shown = ref<Area | null>(null)
const strength = ref(0.5)
const problem = ref<'image' | 'noSignature' | null>(null)
let photo: { pixels: Pixels; darkness: Float32Array } | null = null
let picks = 0

function emptyPreview() {
  const context = preview.value!.getContext('2d')!
  context.clearRect(0, 0, WIDTH, HEIGHT)
  shown.value = null
  problem.value = null
  return context
}

/** In the middle of the preview. */
function middle(width: number, height: number): Area {
  const [left, top] = [(WIDTH - width) / 2, (HEIGHT - height) / 2]
  return { left, top, right: left + width, bottom: top + height }
}

function showName() {
  const context = emptyPreview()
  const text = name.value.trim()
  const measure = (size: number) => {
    Object.assign(context, { font: `${size}px ${HANDWRITING}`, fillStyle: INK, textAlign: 'left' })
    const { actualBoundingBoxLeft: left, actualBoundingBoxRight: right, actualBoundingBoxAscent: up, actualBoundingBoxDescent: down } = context.measureText(text)
    return { left, up, width: left + right, height: up + down }
  }
  const full = measure(NAME_SIZE)
  if (!text || full.width <= 0 || full.height <= 0) return
  const { left, up, width, height } = measure(NAME_SIZE * Math.min(1, ROOM.width / full.width, ROOM.height / full.height))
  const place = middle(width, height)
  context.fillText(text, place.left + left, place.top + up)
  shown.value = place
}

async function readPicture(file: File) {
  const bitmap = await createImageBitmap(file)
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const context = Object.assign(document.createElement('canvas'), { width, height }).getContext('2d')!
    // Some pictures already have no paper.
    context.fillStyle = '#fff'
    context.fillRect(0, 0, width, height)
    context.drawImage(bitmap, 0, 0, width, height)
    return context.getImageData(0, 0, width, height)
  } finally {
    bitmap.close()
  }
}

async function pick([file]: File[]) {
  if (!file) return
  const own = ++picks
  const pixels = await readPicture(file).catch(() => null)
  if (own !== picks || way.value !== 'picture') return
  photo = pixels && { pixels, darkness: darknessOf(pixels) }
  showPicture()
  if (!pixels) problem.value = 'image'
}

function showPicture() {
  const context = emptyPreview()
  if (!photo) return
  const { data, width, height } = photo.pixels
  const ink = new ImageData(new Uint8ClampedArray(data), width, height)
  const found = keepInk(ink, photo.darkness, strength.value)
  if (!found) {
    problem.value = 'noSignature'
    return
  }
  const whole = Object.assign(document.createElement('canvas'), { width, height })
  whole.getContext('2d')!.putImageData(ink, 0, 0)
  const [across, down] = [found.right - found.left, found.bottom - found.top]
  const fit = Math.min(ROOM.width / across, ROOM.height / down)
  const place = middle(across * fit, down * fit)
  context.imageSmoothingQuality = 'high'
  context.drawImage(whole, found.left, found.top, across, down, place.left, place.top, across * fit, down * fit)
  shown.value = place
}

watch([way, name, strength], () => {
  if (way.value === 'type') showName()
  else if (way.value === 'picture') showPicture()
  else problem.value = null
}, { flush: 'post' })
onBeforeUnmount(() => picks++)

// --- Placing -------------------------------------------------------------

const canPlace = computed(() => (way.value === 'draw' ? !empty.value : !!shown.value))

function use(image: string, ratio: number) {
  lastSignature.value = { image, ratio }
  emit('place', image, ratio)
}

/** The button with the focus disappears. */
async function forget() {
  lastSignature.value = null
  await nextTick()
  ways.value?.querySelector<HTMLElement>('input:checked')?.focus()
}

function place() {
  if (!canPlace.value) return
  const isDrawn = way.value === 'draw'
  const ink = isDrawn ? area : shown.value!
  const space = LINE / 2 + MARGIN
  const left = Math.max(0, Math.floor(ink.left - space))
  const top = Math.max(0, Math.floor(ink.top - space))
  const width = Math.min(WIDTH, Math.ceil(ink.right + space)) - left
  const height = Math.min(HEIGHT, Math.ceil(ink.bottom + space)) - top
  const cut = document.createElement('canvas')
  cut.width = width
  cut.height = height
  cut.getContext('2d')!.drawImage(isDrawn ? canvas.value! : preview.value!, -left, -top)
  use(cut.toDataURL('image/png'), height / width)
}
</script>

<template>
  <div class="pad">
    <div v-if="lastSignature" class="last">
      <img :src="lastSignature.image" :alt="t.lastSignature" />
      <button type="button" class="button" @click="use(lastSignature.image, lastSignature.ratio)">{{ t.useAgain }}</button>
      <button type="button" class="button" @click="forget">{{ t.forgetSignature }}</button>
      <p>{{ t.signatureKept }}</p>
    </div>
    <div ref="ways" class="ways" role="radiogroup" :aria-label="t.signature">
      <label v-for="(label, value) in WAYS" :key="value">
        <input v-model="way" type="radio" name="signature-way" :value="value" />{{ t[label] }}
      </label>
    </div>
    <label v-if="way === 'type'" class="name">
      {{ t.yourName }}
      <input v-model="name" class="field" autocomplete="off" spellcheck="false" maxlength="80" @keydown.enter="!$event.isComposing && place()" />
    </label>
    <div v-if="way === 'picture'" class="actions">
      <FilePicker accept=".jpg,.jpeg,.jfif,.png" @pick="pick">{{ t.choosePicture }}</FilePicker>
      <label class="strength">
        {{ t.signatureStrength }}
        <input v-model.number="strength" type="range" min="0" max="1" step="0.05" />
      </label>
    </div>
    <p v-if="problem" class="problem" role="alert">{{ problem === 'image' ? t.pdfProblems.image : t.noSignatureFound }}</p>
    <p>
      <template v-if="way === 'draw'">{{ t.signatureHelp }}</template>
      <template v-if="way === 'picture'">{{ t.signaturePictureHelp }}</template>
      {{ t.signatureNote }}
    </p>
    <canvas v-if="way !== 'draw'" ref="preview" :width="WIDTH" :height="HEIGHT" role="img" :aria-label="t.signaturePreview"></canvas>
    <canvas v-show="way === 'draw'" ref="canvas" class="paper" :width="WIDTH" :height="HEIGHT" role="img" :aria-label="t.signatureHelp" @pointerdown.prevent="followDrag($event, () => draw($event))"></canvas>
    <div class="actions">
      <button type="button" class="button" @click="emit('cancel')">{{ t.cancel }}</button>
      <button v-if="way === 'draw'" type="button" class="button" :disabled="empty" @click="clear">{{ t.clear }}</button>
      <button type="button" class="button primary" :disabled="!canPlace" @click="place">{{ t.placeSignature }}</button>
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

.problem {
  color: var(--danger);
}

.last,
.ways {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 1rem;
}

.last {
  gap: 0.5rem;
}

.last img {
  width: 6rem;
  height: 2.5rem;
  border: 1px solid var(--field-line);
  border-radius: var(--radius);
  background: #fff;
  forced-color-adjust: none;
  object-fit: contain;
}

.ways label {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 2.25rem;
}

.ways input {
  width: 1.125rem;
  height: 1.125rem;
  margin: 0;
  accent-color: var(--accent);
}

.name {
  max-width: 28rem;
}

.strength {
  display: flex;
  flex: 1 1 12rem;
  align-items: center;
  gap: 0.5rem;
  max-width: 20rem;
}

.strength input {
  flex: 1 1 6rem;
  min-width: 0;
  min-height: 1.5rem;
}

canvas {
  width: 100%;
  max-width: 28rem;
  border: 1px solid var(--field-line);
  border-radius: var(--radius);
  background: #fff;
  /* A contrast theme would make the background as dark as the ink. */
  forced-color-adjust: none;
}

.paper {
  cursor: crosshair;
  touch-action: none;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}
</style>
