<script setup lang="ts">
import {
  ArrowBigLeft, ArrowBigRight, FileOutput, FilePlus, Hash, Images, Plus, RotateCcw, RotateCw, Save, Signature, Trash2, Undo2,
} from '@lucide/vue'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useAnnouncement } from '@/composables/useAnnouncement'
import { useFiles } from '@/composables/useFiles'
import { choosePdfPassword, inheritLock, maySaveAsPictures, unlocked } from '@/composables/usePdfPassword'
import { mayBreakSignature } from '@/composables/useSignatureQuestion'
import { t } from '@/i18n'
import { giveFocus } from '@/lib/focus'
import { splitName, withEnding } from '@/lib/names'
import { explainError, explainSaveError } from '@/lib/operations'
import {
  changePages, checkPdf, extractPages, formatPages, isBox, moveItems, parsePages, quarterTurns,
  PdfError, type PageChoice, type Placed, type Stamp,
} from '@/lib/pdf'
import { addToEnd, numberStamps, type Addition, type Numbering } from '@/lib/pdfAdd'
import { blackOut, type BlackedOut } from '@/lib/pdfBlackOut'
import type { PdfDetails } from '@/lib/pdfDetails'
import { openPages, type PdfPages } from '@/lib/pdfPages'
import { picturesOf, type PictureType } from '@/lib/pdfPictures'
import FilePicker from './FilePicker.vue'
import PdfBlackedOut from './PdfBlackedOut.vue'
import PdfNumbers from './PdfNumbers.vue'
import PdfPage from './PdfPage.vue'
import PdfPictures from './PdfPictures.vue'
import PdfStamp from './PdfStamp.vue'
import ToolButton from './ToolButton.vue'
import UnsavedText from './UnsavedText.vue'

const THUMBNAIL_WIDTH = 280
/** A longer list of pages is only counted in the name of a new file. */
const MAX_LIST = 40

/** With `signs` someone came to write on a page, so the page for that comes first. */
const props = defineProps<{ file: File; saving: boolean; signs?: boolean }>()
const emit = defineEmits<{ change: [changed: boolean]; save: []; stamping: [isStamping: boolean] }>()
const { savePdfCopy, savePictures } = useFiles()
const { announcement, announce } = useAnnouncement()

const pdf = shallowRef<PdfPages | null>(null)
const choices = shallowRef<PageChoice[]>([])
/** The pages in the original file that are selected, so a selection survives moving. */
const selected = shallowRef<ReadonlySet<number>>(new Set())
const stamps = shallowRef<Placed[]>([])
const stamping = ref<number | null>(null)
const range = ref<string | null>(null)
const rangeProblem = ref(false)
/** A function, so the message follows the language. */
const problem = shallowRef<(() => string) | null>(null)
const details = shallowRef<PdfDetails | null>(null)
const removesDetails = ref(false)
let signed = false
let active = true

/** The file with the added pages at its end. The pages of the original keep their number. */
const base = shallowRef(props.file)
let untouched: PdfPages | null = null
const originalCount = ref(0)
/** Page numbers, and a text on every page. */
const numbering = shallowRef<Numbering | null>(null)
const numbers = shallowRef<Stamp[]>([])

const original = () => Array.from({ length: originalCount.value }, (_, index) => ({ index, turn: 0 }))
const isSelected = ({ index }: PageChoice) => selected.value.has(index)
const positions = computed(() =>
  choices.value.flatMap((choice, position) => (isSelected(choice) ? [position] : [])),
)
const changed = computed(
  () =>
    removesDetails.value ||
    stamps.value.length > 0 ||
    numbering.value !== null ||
    choices.value.length !== originalCount.value ||
    choices.value.some(({ index, turn }, position) => index !== position || turn !== 0),
)
watch(changed, (value) => emit('change', value))
watch(stamping, (page) => emit('stamping', page !== null))

const detailNames = computed(() => {
  if (!details.value) return ''
  const { kinds, attachments } = details.value
  const names = kinds.map((kind) => t.value.pdfDetailKinds[kind])
  if (attachments) names.push(t.value.attachedFiles(attachments))
  return names.join(', ')
})

/** Something is only blacked out in the result, which is shown before it is saved. */
const result = shallowRef<(BlackedOut & { isPart: boolean }) | null>(null)
const blackingOut = ref(false)
/** Someone saw the result, and wants it in place of the original. */
let isApproved = false

const stampedPosition = computed(() => choices.value.findIndex(({ index }) => index === stamping.value))
const pageStamps = computed({
  get: () => stamps.value.filter(({ page }) => page === stamping.value),
  set: (next) => (stamps.value = [...stamps.value.filter(({ page }) => page !== stamping.value), ...next]),
})

onMounted(async () => {
  try {
    const checked = await checkPdf(props.file)
    signed = checked.signed
    const opened = await openPages(props.file)
    if (!active) return opened.close()
    if (opened.count !== checked.count) {
      opened.close()
      // The two libraries read a damaged file differently, so saving would drop or mix up pages.
      throw new PdfError('damaged')
    }
    details.value = checked.details
    pdf.value = untouched = opened
    originalCount.value = opened.count
    choices.value = original()
    if (!props.signs) return
    if (choices.value.length === 1) stamp(choices.value[0]!.index)
    else {
      picksPage.value = true
      announce(t.value.pickPage)
    }
  } catch (error) {
    problem.value = () => explainError(error)
  }
})
onBeforeUnmount(() => {
  active = false
  if (pdf.value !== untouched) pdf.value?.close()
  untouched?.close()
})

/** The next click on a page opens it to write on. */
const picksPage = ref(false)

function stamp(index: number) {
  picksPage.value = false
  // Also selected, so the button to go on with this page works afterwards.
  selected.value = new Set([index])
  stamping.value = index
}

const pageList = useTemplateRef('pageList')
const addButton = useTemplateRef('addButton')
const numbersButton = useTemplateRef('numbersButton')
const selectButton = useTemplateRef('selectButton')
const clearButton = useTemplateRef('clearButton')
const focusPage = (position: number) => giveFocus(() => pageList.value?.querySelectorAll('button')[position])

// --- Selecting -----------------------------------------------------------

/** Where a range starts, and what was selected before it. Changes when someone selects a single page. */
let rangeStart: { index: number; before: ReadonlySet<number> } | null = null

function toggle(index: number) {
  const next = new Set(selected.value)
  if (!next.delete(index)) next.add(index)
  selected.value = next
  rangeStart = { index, before: next }
}

function selectAll(select: boolean) {
  picksPage.value = false
  selected.value = new Set(select ? choices.value.map(({ index }) => index) : [])
  rangeStart = null
}

/** Selects everything from the last clicked page up to this one. */
function selectUpTo(position: number, from: number) {
  const known = choices.value.findIndex(({ index }) => index === rangeStart?.index)
  if (known < 0) rangeStart = { index: choices.value[from]!.index, before: selected.value }
  const [first, last] = [known < 0 ? from : known, position].toSorted((a, b) => a - b)
  const range = choices.value.slice(first, last! + 1).map(({ index }) => index)
  selected.value = new Set([...rangeStart!.before, ...range])
}

function click(event: MouseEvent, position: number) {
  if (picksPage.value) stamp(choices.value[position]!.index)
  else if (event.shiftKey) selectUpTo(position, position)
  else toggle(choices.value[position]!.index)
}

function press(event: KeyboardEvent) {
  if (event.key.toLowerCase() === 'a' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    selectAll(true)
    return
  }
  const buttons = [...(event.currentTarget as HTMLElement).querySelectorAll('button')]
  const from = buttons.indexOf(event.target as HTMLButtonElement)
  if (!event.shiftKey || from < 0) return
  const top = buttons[0]!.offsetTop
  const columns = buttons.filter(({ offsetTop }) => offsetTop === top).length
  const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }
  const step = steps[event.key]
  if (!step) return
  event.preventDefault()
  const position = Math.min(Math.max(from + step, 0), buttons.length - 1)
  selectUpTo(position, from)
  buttons[position]!.focus()
}

function rotate(direction: 1 | -1) {
  choices.value = choices.value.map((choice) =>
    isSelected(choice) ? { ...choice, turn: quarterTurns(choice.turn + direction) } : choice,
  )
  announce(t.value.pagesTurned(positions.value.map((position) => position + 1), direction > 0))
}

function remove() {
  const first = positions.value[0]!
  const before = choices.value.length
  choices.value = choices.value.filter((choice) => !isSelected(choice))
  const kept = new Set(choices.value.map(({ index }) => index))
  stamps.value = stamps.value.filter(({ page }) => kept.has(page))
  selectAll(false)
  focusPage(Math.min(first, choices.value.length - 1))
  announce(t.value.pagesDeleted(before - choices.value.length, choices.value.length))
}

function movePages(isMoving: (choice: PageChoice) => boolean, position: number) {
  choices.value = moveItems(choices.value, isMoving, position)
  const place = choices.value.findIndex(isMoving) + 1
  announce(t.value.pagesMoved(choices.value.filter(isMoving).length, place, choices.value.length))
}

const moveSelected = (position: number) => movePages(isSelected, position)
const moveEarlier = () => moveSelected(Math.max(0, positions.value[0]! - 1))
const moveLater = () => moveSelected(Math.min(choices.value.length, positions.value.at(-1)! + 2))

// --- Dragging ------------------------------------------------------------

const dragged = ref<number | null>(null)
/** Where the dragged pages would go. */
const target = ref<number | null>(null)

function startDrag(event: DragEvent, index: number) {
  dragged.value = index
  event.dataTransfer!.effectAllowed = 'move'
  // Firefox only starts dragging when there is some data.
  event.dataTransfer!.setData('text/plain', '')
}

function dragOver(event: DragEvent, position: number) {
  if (dragged.value === null) return
  event.preventDefault()
  const { left, width } = (event.currentTarget as HTMLElement).getBoundingClientRect()
  target.value = event.clientX > left + width / 2 ? position + 1 : position
}

function endDrag(moves: boolean) {
  const index = dragged.value
  if (moves && index !== null && target.value !== null) {
    // Dragging a selected page takes the whole selection along.
    const isMoving = selected.value.has(index) ? isSelected : (choice: PageChoice) => choice.index === index
    movePages(isMoving, target.value)
  }
  dragged.value = null
  target.value = null
}

// --- Adding pages --------------------------------------------------------

const isAdding = ref(false)
const isWorking = ref(false)
const isNumbering = ref(false)
/** Where added pages go: after the selection, or at the end. */
const addPosition = computed(() => (positions.value.at(-1) ?? choices.value.length - 1) + 1)

async function add(addition: Addition) {
  if (isWorking.value) return
  problem.value = null
  isWorking.value = true
  try {
    // Only a PDF has the word that this looks for.
    const added = addition instanceof File ? await unlocked(addition) : addition
    if (!added || !active) return
    const next = await addToEnd(base.value, props.file.name, added)
    if (added instanceof File) inheritLock(props.file, added)
    const opened = await openPages(next)
    if (!active) return opened.close()
    const from = pdf.value!.count
    const pages = Array.from({ length: opened.count - from }, (_, index) => ({ index: from + index, turn: 0 }))
    choices.value = choices.value.toSpliced(addPosition.value, 0, ...pages)
    if (pdf.value !== untouched) pdf.value?.close()
    pdf.value = opened
    base.value = next
    // Another added page then goes after this one.
    selected.value = new Set(pages.map(({ index }) => index))
    rangeStart = null
    announce(t.value.pagesAdded(pages.length))
  } catch (error) {
    const name = error instanceof PdfError && error.file
    problem.value = () => (name ? `${name}${t.value.colon}` : '') + explainError(error)
  } finally {
    isWorking.value = false
  }
}

function addBlank() {
  const { index, turn } = choices.value[addPosition.value - 1]!
  add({ sameAs: { index, turn } })
}

// --- Page numbers --------------------------------------------------------

const ruler = document.createElement('canvas').getContext('2d')
function measure(text: string, size: number) {
  if (!ruler) return 0
  // The saved text uses Helvetica, and Arial has the same letter widths.
  ruler.font = '100px Helvetica, Arial, sans-serif'
  return (ruler.measureText(text).width / 100) * size
}

async function numbersFor(pages: PageChoice[]): Promise<Stamp[]> {
  const [settings, opened] = [numbering.value, pdf.value]
  if (!settings || !opened) return []
  const sized = await Promise.all(pages.map(async (choice) => ({ ...choice, ...(await opened.size(choice.index, choice.turn)) })))
  return numberStamps(sized, settings, measure)
}
watch([choices, numbering], async (_, __, onCleanup) => {
  let isOld = false
  onCleanup(() => (isOld = true))
  const next = await numbersFor(choices.value).catch(() => [])
  if (!isOld) numbers.value = next
})

const placedOn = (page: number) => [...stamps.value, ...numbers.value].filter((item) => item.page === page)

// --- Saving --------------------------------------------------------------

function startOver() {
  if (pdf.value !== untouched) pdf.value?.close()
  pdf.value = untouched
  base.value = props.file
  choices.value = original()
  stamps.value = []
  numbering.value = null
  isNumbering.value = false
  removesDetails.value = false
  selectAll(false)
  problem.value = null
  focusPage(0)
}

function stopStamping() {
  stamping.value = null
  giveFocus(() => addButton.value?.$el)
}

function toggleExtract() {
  range.value = range.value === null ? formatPages(positions.value) : null
  rangeProblem.value = false
}

const hasBoxes = (pages: PageChoice[]) => stamps.value.some((item) => isBox(item) && pages.some(({ index }) => index === item.page))
const withoutBoxes = () => stamps.value.filter((item): item is Stamp => !isBox(item))

async function showBlackedOut(pages: PageChoice[], isPart = false) {
  if (blackingOut.value) return
  problem.value = null
  blackingOut.value = true
  try {
    const made = await blackOut(base.value, props.file.name, pages, [...stamps.value, ...(await numbersFor(pages))], isPart)
    if (active) result.value = { ...made, isPart }
  } catch (error) {
    problem.value = () => explainSaveError(error)
  } finally {
    blackingOut.value = false
  }
}

function closeResult() {
  result.value = null
  giveFocus(() => addButton.value?.$el)
}

async function saveBlackedOut() {
  const { file, isPart } = result.value!
  const suggestion = withEnding(splitName(props.file.name).base, ` - ${t.value.blackedOutName}.pdf`)
  const protect = await choosePdfPassword(props.file)
  if (!protect) return
  const isSaved = await savePdfCopy(suggestion, async (name) => new File([file], name, { type: file.type }), protect)
  if (!isSaved || !active) return
  result.value = null
  range.value = null
  if (!isPart) startOver()
}

function replaceOriginal() {
  isApproved = true
  emit('save')
}

async function extract() {
  const chosen = parsePages(range.value ?? '', choices.value.length)
  rangeProblem.value = !chosen
  if (!chosen) return
  const pages = chosen.map((position) => choices.value[position]!)
  if (hasBoxes(pages)) return showBlackedOut(pages, true)
  const list = formatPages(chosen)
  const { extractedPages, extractedCount } = t.value
  const ending = list.length > MAX_LIST ? extractedCount(chosen.length) : extractedPages(list)
  const suggestion = withEnding(splitName(props.file.name).base, ` - ${ending}.pdf`)
  const protect = await choosePdfPassword(props.file)
  if (!protect) return
  await savePdfCopy(suggestion, async (name) => extractPages(base.value, name, pages, [...withoutBoxes(), ...(await numbersFor(pages))]), protect)
}

// --- Pictures ------------------------------------------------------------

/** Whether the selected pages are shown as they become pictures. */
const picturing = ref(false)
const isSavingPictures = ref(false)
const picturesButton = useTemplateRef('picturesButton')
const pagesToDraw = computed(() =>
  choices.value.map((choice, position) => ({ ...choice, number: position + 1 })).filter(isSelected),
)

async function saveAsPictures(type: PictureType, dotsPerInch: number) {
  const [file, pages, count] = [base.value, pagesToDraw.value, choices.value.length]
  const placed = [...stamps.value, ...(await numbersFor(choices.value))]
  const { base: name } = splitName(props.file.name)
  if (!(await maySaveAsPictures(props.file))) return
  isSavingPictures.value = true
  await savePictures(name, pages.length, (signal) => picturesOf(file, name, pages, placed, { type, dotsPerInch, signal, count }))
  isSavingPictures.value = false
}

function stopPicturing() {
  picturing.value = false
  giveFocus(() => picturesButton.value?.$el)
}

async function makeFile(): Promise<File | null> {
  const made = isApproved ? result.value : null
  isApproved = false
  if (hasBoxes(choices.value) && !made) {
    stamping.value = null
    // An open result can be of a part of the pages.
    result.value = null
    await showBlackedOut(choices.value)
    return null
  }
  if (signed && !(await mayBreakSignature())) return null
  if (made) return made.file
  problem.value = null
  try {
    const placed = [...withoutBoxes(), ...(await numbersFor(choices.value))]
    return await changePages(base.value, props.file.name, choices.value, placed, removesDetails.value)
  } catch (error) {
    problem.value = () => explainSaveError(error)
    return null
  }
}

defineExpose({ makeFile })
</script>

<template>
  <div class="editor">
    <p class="visually-hidden" role="status">{{ announcement }}</p>
    <p v-if="problem" class="problem" role="alert">{{ problem() }}</p>
    <p v-else-if="!pdf" class="help" role="status">{{ t.loadingPreview }}</p>

    <p v-if="blackingOut" class="help" role="status">{{ t.blackingOut }}</p>

    <PdfBlackedOut
      v-if="result"
      :result="result"
      :replaces="!result.isPart"
      :saving="saving"
      @copy="saveBlackedOut"
      @replace="replaceOriginal"
      @back="closeResult"
      @error="(error) => { result = null; problem = () => explainError(error) }"
    />

    <PdfStamp
      v-else-if="pdf && stamping !== null"
      v-model="pageStamps"
      :pages="pdf"
      :index="stamping"
      :turn="choices[stampedPosition]!.turn"
      :number="stampedPosition + 1"
      @done="stopStamping"
    />
    <PdfPictures
      v-else-if="pdf && picturing"
      :pages="pdf"
      :choices="pagesToDraw"
      :stamps="[...stamps, ...numbers]"
      :saving="isSavingPictures"
      @save="saveAsPictures"
      @back="stopPicturing"
    />
    <footer v-if="pdf && stamping !== null">
      <span class="saving"><UnsavedText :shown="changed" /></span>
    </footer>

    <template v-if="pdf && stamping === null && !result && !picturing">
      <div class="selecting">
        <p aria-live="polite">{{ picksPage ? t.pickPage : positions.length ? t.pagesSelected(positions.length) : t.pagesHelp }}</p>
        <button ref="selectButton" type="button" class="button" :disabled="positions.length === choices.length" @click="selectAll(true); giveFocus(() => clearButton)">{{ t.selectAll }}</button>
        <button ref="clearButton" type="button" class="button" :disabled="!positions.length" @click="selectAll(false); giveFocus(() => selectButton)">{{ t.clearSelection }}</button>
      </div>
      <div v-if="detailNames" class="details">
        <p role="status">{{ removesDetails ? t.pdfDetailsRemoved : t.pdfDetails(detailNames) }}</p>
        <button type="button" class="button" :aria-pressed="removesDetails" @click="removesDetails = !removesDetails">
          {{ t.removePdfDetails }}
        </button>
      </div>
      <ol ref="pageList" class="pages" :aria-label="t.pages" @keydown="press">
        <li
          v-for="(choice, position) in choices"
          :key="choice.index"
          :class="{ dragged: dragged === choice.index, before: target === position, after: target === choices.length && position === choices.length - 1 }"
          draggable="true"
          @dragstart="startDrag($event, choice.index)"
          @dragover="dragOver($event, position)"
          @drop.prevent="endDrag(true)"
          @dragend="endDrag(false)"
        >
          <button
            type="button"
            :aria-pressed="isSelected(choice)"
            :aria-label="t.pageName(position + 1, choice.index < originalCount ? choice.index + 1 : null, choice.turn !== 0)"
            @click="click($event, position)"
          >
            <span class="thumbnail" aria-hidden="true">
              <PdfPage
                class="sheet"
                :pages="pdf"
                :index="choice.index"
                :turn="choice.turn"
                :width="THUMBNAIL_WIDTH"
                :stamps="placedOn(choice.index)"
                :label="t.page(position + 1)"
              />
            </span>
            {{ position + 1 }}
          </button>
        </li>
      </ol>

      <form v-if="range !== null" class="extract" @submit.prevent="extract">
        <label>
          {{ t.extractRange }}
          <input v-model="range" class="field" autocomplete="off" :aria-invalid="rangeProblem" aria-describedby="range-problem" @input="rangeProblem = false" />
        </label>
        <button class="button">{{ t.save }}</button>
        <p id="range-problem" class="problem" role="alert">{{ rangeProblem ? t.extractRangeWrong(choices.length) : '' }}</p>
      </form>

      <div v-if="isAdding" class="adding" role="group" :aria-label="t.addPages">
        <button type="button" class="button" :disabled="isWorking" @click="addBlank"><Plus aria-hidden="true" />{{ t.blankPage }}</button>
        <FilePicker accept=".pdf,.jpg,.jpeg,.jfif,.png" :disabled="isWorking" @pick="([file]) => file && add(file)">
          <FilePlus aria-hidden="true" />{{ t.pagesFromFile }}
        </FilePicker>
        <p>{{ isWorking ? t.addingPages : t.addPagesHelp }}</p>
      </div>
      <PdfNumbers v-if="isNumbering" v-model="numbering" @close="isNumbering = false; giveFocus(() => numbersButton?.$el)" />

      <footer>
        <ToolButton :icon="RotateCcw" :label="t.toolLabels.rotateLeft" :help="t.rotateLeft" :disabled="!positions.length" @click="rotate(-1)" />
        <ToolButton :icon="RotateCw" :label="t.toolLabels.rotateRight" :help="t.rotateRight" :disabled="!positions.length" @click="rotate(1)" />
        <ToolButton :icon="ArrowBigLeft" :label="t.toolLabels.earlier" :help="t.moveEarlier" :disabled="!positions.length" @click="moveEarlier" />
        <ToolButton :icon="ArrowBigRight" :label="t.toolLabels.later" :help="t.moveLater" :disabled="!positions.length" @click="moveLater" />
        <ToolButton :icon="Trash2" :label="t.toolLabels.delete" :help="t.deletePages" :disabled="!positions.length || positions.length === choices.length" @click="remove" />
        <ToolButton ref="addButton" :icon="Signature" :label="t.toolLabels.stamp" :help="t.addToPage" :disabled="positions.length !== 1" @click="stamp(choices[positions[0]!]!.index)" />
        <ToolButton :icon="FileOutput" :label="t.toolLabels.extract" :help="t.extractPages" :aria-pressed="range !== null" @click="toggleExtract" />
        <ToolButton :icon="FilePlus" :label="t.addPages" :aria-expanded="isAdding" @click="isAdding = !isAdding" />
        <ToolButton ref="numbersButton" :icon="Hash" :label="t.pageNumbers" :aria-expanded="isNumbering" @click="isNumbering = !isNumbering" />
        <ToolButton ref="picturesButton" :icon="Images" :label="t.toolLabels.pictures" :help="t.savePictures" :disabled="!positions.length" @click="picturing = true" />
        <ToolButton :icon="Undo2" :label="t.toolLabels.startOver" :help="t.startOver" :disabled="!changed" @click="startOver" />
        <span class="saving">
          <UnsavedText :shown="changed" />
          <button type="button" class="button primary" :disabled="!changed || saving || blackingOut || isWorking" @click="hasBoxes(choices) ? showBlackedOut(choices) : emit('save')">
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

.help,
.problem {
  padding: 0 1rem 0.75rem;
}

.help {
  color: var(--muted);
}

.problem {
  color: var(--danger);
}

.selecting,
.details {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  padding: 0 1rem 0.75rem;
}

.selecting p {
  flex: 1 1 10rem;
  color: var(--muted);
}

.details p {
  flex: 1 1 12rem;
  overflow-wrap: anywhere;
}

.details [aria-pressed='true'] {
  background: var(--selected);
}

.pages {
  display: grid;
  flex: 1 0 12rem;
  grid-template-columns: repeat(auto-fill, minmax(8rem, 1fr));
  align-content: start;
  gap: 0.5rem;
  padding: 0.25rem 1rem 1rem;
  overflow: auto;
}

li {
  position: relative;
}

.dragged {
  opacity: 0.5;
}

.before::before,
.after::after {
  position: absolute;
  z-index: 1;
  inset-block: 0;
  width: 3px;
  border-radius: 2px;
  background: var(--accent);
  content: '';
}

.before::before {
  left: calc(-0.25rem - 1.5px);
}

.after::after {
  right: calc(-0.25rem - 1.5px);
}

li button {
  display: grid;
  gap: 0.375rem;
  justify-items: center;
  width: 100%;
  padding: 0.5rem;
  border: 0;
  border-radius: var(--radius);
  background: none;
  font-variant-numeric: tabular-nums;
}

li button:hover {
  background: var(--hover);
}

.thumbnail {
  display: grid;
  place-items: center;
  width: 100%;
  height: 9.5rem;
  container-type: size;
}

.sheet {
  width: min(100cqw, 100cqh * var(--ratio));
}

li [aria-pressed='true'] {
  background: var(--selected);
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.adding {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  padding: 0.625rem 1rem;
  border-block-start: 1px solid var(--line);
}

.adding p {
  flex: 1 1 14rem;
  color: var(--muted);
}

.extract {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0 0.5rem;
  padding: 0.625rem 1rem 0;
  border-block-start: 1px solid var(--line);
}

.extract label {
  flex: 1 1 8rem;
}

.extract .problem {
  flex-basis: 100%;
  min-height: 1.45em;
  padding: 0.25rem 0;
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

footer [aria-pressed='true'] {
  background: var(--selected);
  color: var(--text);
}
</style>
