<script setup lang="ts">
import { AArrowDown, AArrowUp, ArrowLeft, Plus, Signature, Square, Trash2, Type } from '@lucide/vue'
import { computed, nextTick, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useAnnouncement } from '@/composables/useAnnouncement'
import { locale, t } from '@/i18n'
import { keepMiddle } from '@/composables/useZoom'
import { giveFocus } from '@/lib/focus'
import { followDrag } from '@/lib/drag'
import { edgeScroll } from '@/lib/edgeScroll'
import { isBox, quarterTurns, TEXT_SIZES, needsPicture, type BlackBox, type Placed } from '@/lib/pdf'
import { shownArea } from '@/lib/pdfBlackOut'
import type { PdfPages } from '@/lib/pdfPages'
import PdfPage from './PdfPage.vue'
import PdfStampLayer from './PdfStampLayer.vue'
import SignaturePad from './SignaturePad.vue'
import ToolButton from './ToolButton.vue'
import ZoomBar from './ZoomBar.vue'

const DRAW_WIDTH = 1400
/** A page that is shown larger is drawn sharper, up to what a phone can hold in memory. */
const MAX_DRAW_WIDTH = 2800
const TEXT_SIZE = 14
const GROW = 1.15
/** Holding an arrow key moves on and on, so only the place where it ends is read. */
const PAUSE = 500

const props = defineProps<{ pages: PdfPages; index: number; turn: number; number: number }>()
const emit = defineEmits<{ done: [] }>()
/** What is on this page. */
const stamps = defineModel<Placed[]>({ required: true })

const { announcement, announce } = useAnnouncement()
const activeId = ref<number | null>(null)
const signing = ref(false)
/** Dragging over the page then makes a box. */
const boxing = ref(false)
/** Some of the text can't be saved as real text. */
const isPicture = ref(false)
const field = useTemplateRef('field')
const layers = useTemplateRef('layers')
const stage = useTemplateRef('stage')
/** 1 is as wide as there is room for. */
const zoom = ref(1)
const drawWidth = computed(() => Math.min(DRAW_WIDTH * Math.max(1, Math.ceil(zoom.value)), MAX_DRAW_WIDTH))
const textButton = useTemplateRef('textButton')
const signatureButton = useTemplateRef('signatureButton')
const active = computed(() => stamps.value.find(({ id }) => id === activeId.value) ?? null)
/** What the tools were for before a box is being drawn. Undefined when nothing is drawn. */
const beforeDrawing = shallowRef<Placed | null>()
/** Stays the same while drawing, because other tools would move the page under the pointer. */
const inTools = computed(() => (beforeDrawing.value === undefined ? active.value : beforeDrawing.value))

const activeLayer = () => layers.value?.[stamps.value.findIndex(({ id }) => id === activeId.value)]

onMounted(() => giveFocus(() => textButton.value))

const replace = (stamp: Placed) =>
  (stamps.value = stamps.value.map((item) => (item.id === stamp.id ? stamp : item)))

/** Where the start of the stamp is on the page as it is shown. The stamp can be older than the last turn. */
function shownPlace({ x, y, turn }: Placed): [left: number, top: number] {
  const places: [number, number][] = [[x, y], [1 - y, x], [1 - x, 1 - y], [y, 1 - x]]
  return places[quarterTurns(props.turn - turn)]!
}

const percent = (part: number) => part.toLocaleString(locale.value, { style: 'percent' })

function announceBox(box: BlackBox) {
  const { x, y, width, height } = shownArea(box, props.turn)
  announce(t.value.boxPlace(percent(x), percent(y), percent(width), percent(height)), PAUSE)
}

function change(stamp: Placed) {
  const before = stamps.value.find(({ id }) => id === stamp.id)
  replace(stamp)
  if (isBox(stamp)) return announceBox(stamp)
  if (before?.x === stamp.x && before.y === stamp.y) return
  const [left, top] = shownPlace(stamp).map(percent)
  announce(t.value.stampPlace(left!, top!), PAUSE)
}

function add(stamp: Placed) {
  stamps.value = [...stamps.value, stamp]
  activeId.value = stamp.id
}

/** Where the middle of the part in view is, or the wanted place when that is in view already. */
function inView(x: number, y: number): [x: number, y: number] {
  const sheet = stage.value?.querySelector('.sheet')?.getBoundingClientRect()
  const view = stage.value?.getBoundingClientRect()
  if (!sheet?.width || !view) return [x, y]
  const fit = (wanted: number, start: number, length: number, from: number, seen: number) => {
    const [first, last] = [Math.max(0, (from - start) / length), Math.min(1, (from + seen - start) / length)]
    return wanted >= first && wanted <= last - 0.05 ? wanted : first + (last - first) * wanted
  }
  return [fit(x, sheet.left, sheet.width, view.left, view.width), fit(y, sheet.top, sheet.height, view.top, view.height)]
}

const place = (x: number, y: number) => ({
  id: Date.now() + Math.random(),
  page: props.index,
  turn: props.turn,
  x,
  y,
})

async function addText() {
  signing.value = false
  boxing.value = false
  add({ ...place(...inView(0.1, 0.1)), kind: 'text', text: t.value.text, size: TEXT_SIZE })
  await nextTick()
  field.value?.focus()
  field.value?.select()
}

function addSignature(image: string, ratio: number) {
  signing.value = false
  add({ ...place(...inView(0.55, 0.75)), kind: 'signature', image, ratio, width: 0.3 })
  // The arrow keys can then move it.
  giveFocus(() => activeLayer()?.item)
}

// --- Black boxes ---------------------------------------------------------

/** A smaller drag was probably a tap. */
const MIN_BOX = 0.005

function toggleBoxing() {
  boxing.value = !boxing.value
  signing.value = false
  if (boxing.value) activeId.value = null
}

/** The arrow keys can then move and resize it. */
async function focusBox() {
  await nextTick()
  activeLayer()?.item?.focus()
}

function addBox() {
  add({ ...place(...inView(0.3, 0.45)), kind: 'box', width: 0.4, height: 0.05 })
  focusBox()
}

function startBox(event: PointerEvent) {
  if (!isEmptySpot(event)) return
  const sheet = event.currentTarget as HTMLElement
  const inside = (value: number) => Math.min(Math.max(value, 0), 1)
  const at = ({ clientX, clientY }: PointerEvent) => {
    // The page can scroll meanwhile.
    const { left, top, width, height } = sheet.getBoundingClientRect()
    return [inside((clientX - left) / width), inside((clientY - top) / height)] as const
  }
  followDrag(event, () => {
    beforeDrawing.value = active.value
    const [x, y] = at(event)
    const box: BlackBox = { ...place(x, y), kind: 'box', width: 0, height: 0 }
    add(box)
    let last = box
    let pointer = event
    const draw = () => {
      const [right, down] = at(pointer)
      last = { ...box, x: Math.min(x, right), y: Math.min(y, down), width: Math.abs(right - x), height: Math.abs(down - y) }
      replace(last)
    }
    const scroller = edgeScroll(stage.value, draw)
    return {
      move(moved) {
        pointer = moved
        draw()
        scroller.move(moved)
      },
      end() {
        scroller.stop()
        beforeDrawing.value = undefined
        if (last.width < MIN_BOX || last.height < MIN_BOX) {
          stamps.value = stamps.value.filter(({ id }) => id !== box.id)
          activeId.value = null
          return
        }
        announceBox(last)
        focusBox()
      },
    }
  })
}

function cancelSignature() {
  signing.value = false
  giveFocus(() => signatureButton.value)
}

function write(event: Event) {
  const { value } = event.target as HTMLTextAreaElement
  if (active.value?.kind === 'text') replace({ ...active.value, text: value })
}

function setSize(event: Event) {
  const input = event.target as HTMLInputElement
  if (active.value?.kind !== 'text') return
  // An empty field has no nearest size, so that one goes back to the size that is used.
  const wanted = input.value ? Number(input.value) : active.value.size
  const size = Math.min(Math.max(wanted, TEXT_SIZES.min), TEXT_SIZES.max)
  input.value = String(size)
  replace({ ...active.value, size })
}

function remove(id: number) {
  stamps.value = stamps.value.filter((stamp) => stamp.id !== id)
  activeId.value = null
  giveFocus(() => textButton.value)
}

const scale = (factor: number) => activeLayer()?.scale(factor)

// --- Moving with a tap ---------------------------------------------------

/** More movement than this is scrolling or dragging. */
const TAP = 10
let pressed: { x: number; y: number } | null = null

const isEmptySpot = ({ target }: Event) => !(target as Element).closest('.stamp')

function startTap(event: PointerEvent) {
  pressed = null
  if (boxing.value) return startBox(event)
  // On a touch screen the first tap next to a text field is often only to close the keyboard.
  const closesKeyboard = event.pointerType === 'touch' && document.activeElement === field.value
  pressed = event.isPrimary && isEmptySpot(event) && !closesKeyboard ? { x: event.clientX, y: event.clientY } : null
}

/** A click also comes after a tap, but not after scrolling. */
function endTap(event: MouseEvent) {
  const start = pressed
  pressed = null
  if (!start || signing.value || !isEmptySpot(event)) return
  if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > TAP) return
  activeLayer()?.moveMiddleTo(event.clientX, event.clientY)
}

const labelOf = (stamp: Placed) => {
  if (isBox(stamp)) return t.value.blackBox
  return stamp.kind === 'text' ? `${t.value.text}${t.value.colon}${stamp.text}` : t.value.signature
}

function done() {
  stamps.value = stamps.value.filter((stamp) => stamp.kind !== 'text' || stamp.text.trim())
  emit('done')
}

watch(
  () => (active.value?.kind === 'text' ? active.value.text : ''),
  async (text, _, onCleanup) => {
    let stopped = false
    onCleanup(() => (stopped = true))
    const found = text !== '' && (await needsPicture(text))
    if (!stopped) isPicture.value = found
  },
)
</script>

<template>
  <div class="stamp-editor">
    <p class="visually-hidden" role="status">{{ announcement }}</p>
    <div class="bar">
      <button ref="textButton" type="button" class="button" @click="addText"><Type aria-hidden="true" />{{ t.addText }}</button>
      <button ref="signatureButton" type="button" class="button" :aria-pressed="signing" @click="signing = !signing; boxing = false">
        <Signature aria-hidden="true" />{{ t.addSignature }}
      </button>
      <button type="button" class="button" :aria-pressed="boxing" @click="toggleBoxing">
        <Square aria-hidden="true" fill="currentColor" />{{ t.blackOut }}
      </button>
      <button type="button" class="button back" @click="done"><ArrowLeft aria-hidden="true" />{{ t.backToPages }}</button>
    </div>

    <div class="tools">
      <SignaturePad v-if="signing" @place="addSignature" @cancel="cancelSignature" />
      <div v-if="boxing" class="row">
        <p>{{ t.blackOutHelp }}</p>
        <button type="button" class="button" @click="addBox"><Plus aria-hidden="true" />{{ t.addBox }}</button>
      </div>
      <template v-if="inTools && !signing">
        <div v-if="inTools.kind === 'text'" class="text">
          <label class="words">
            {{ t.text }}
            <textarea ref="field" class="field" rows="2" :value="inTools.text" spellcheck="false" autocomplete="off" writingsuggestions="false" @input="write"></textarea>
          </label>
          <label>
            {{ t.textSize(TEXT_SIZES.min, TEXT_SIZES.max) }}
            <input class="field" type="number" :min="TEXT_SIZES.min" :max="TEXT_SIZES.max" step="0.5" :value="inTools.size" @change="setSize" />
          </label>
        </div>
        <p v-if="isPicture && inTools.kind === 'text'" role="status">{{ t.textAsPicture }}</p>
        <div class="row">
          <p>{{ inTools.kind === 'box' ? t.boxHelp : t.stampHelp }}</p>
          <ToolButton :icon="AArrowDown" :label="t.smaller" @click="scale(1 / GROW)" />
          <ToolButton :icon="AArrowUp" :label="t.larger" @click="scale(GROW)" />
          <ToolButton :icon="Trash2" :label="t.toolLabels.takeOff" :help="t.removeStamp" @click="remove(inTools.id)" />
        </div>
      </template>
    </div>

    <div ref="stage" class="stage" tabindex="0" role="group" :aria-label="t.pageInView(number)" :style="{ '--zoom': zoom }">
      <PdfPage v-slot="{ size }" class="sheet" :class="{ boxing }" :pages="pages" :index="index" :turn="turn" :width="drawWidth" :stamps="[]" :label="t.page(number)" @pointerdown="startTap" @click="endTap">
        <PdfStampLayer
          v-for="stamp in stamps"
          :key="stamp.id"
          ref="layers"
          :stamp="stamp"
          :turn="turn"
          :size="size"
          editable
          :active="stamp.id === activeId"
          :label="labelOf(stamp)"
          @activate="activeId = stamp.id"
          @change="change"
          @remove="remove(stamp.id)"
        />
      </PdfPage>
    </div>
    <ZoomBar :zoom="zoom" @change="keepMiddle(stage, () => (zoom = $event ?? 1))" />
  </div>
</template>

<style scoped>
.stamp-editor {
  display: flex;
  flex: 1 0 auto;
  flex-direction: column;
}

.bar,
.row,
.text {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}

.bar {
  padding: 0 1rem 0.75rem;
}

.bar .back {
  margin-inline-start: auto;
}

[aria-pressed='true'].button {
  background: var(--selected);
}

.tools {
  display: grid;
  gap: 0.5rem;
  padding: 0 1rem;
}

.tools:not(:empty) {
  padding-block-end: 0.75rem;
}

.text {
  align-items: flex-start;
}

.words {
  flex: 1 1 12rem;
}

.text input {
  width: 5.5rem;
}

.text label {
  display: grid;
}

textarea {
  resize: vertical;
}

.row p {
  flex: 1 1 12rem;
  color: var(--muted);
}

.stage {
  display: grid;
  flex: 1 0 20rem;
  place-items: safe center;
  margin: 0.25rem 1rem 0.5rem;
  overflow: auto;
  container-type: size;
  scrollbar-gutter: stable;
}

.sheet {
  width: calc(100cqw * var(--zoom));
}

.boxing {
  cursor: crosshair;
  touch-action: none;
}
</style>
