<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue'
import { t } from '@/i18n'
import type { PdfForm } from '@/lib/pdfForm'

const props = defineProps<{ form: PdfForm; index: number }>()

const box = useTemplateRef('box')
const canvas = useTemplateRef('canvas')
const layer = useTemplateRef('layer')
/** In points. */
const size = ref({ width: 595, height: 842 })
const shownWidth = ref(595)
const incomplete = ref(false)
let visible = false
let active = true
let drawing: Promise<void> = Promise.resolve()
let request = 0

/** Also for pages out of view, or the Tab key would skip their fields. */
async function addFields() {
  try {
    size.value = await props.form.size(props.index)
    await props.form.addFields(props.index, layer.value!, t.value.formField)
  } catch (error) {
    if (active) console.error(error)
  }
}

/** One at a time, because a canvas can't be drawn on twice at once. */
function draw() {
  const current = ++request
  drawing = drawing.then(async () => {
    if (current !== request) return
    // A large canvas takes a lot of memory, so only pages in view have one.
    if (!visible) {
      canvas.value!.width = 0
      return
    }
    try {
      const width = box.value!.clientWidth * window.devicePixelRatio
      const isComplete = await props.form.draw(props.index, canvas.value!, width)
      if (current === request) incomplete.value = !isComplete
    } catch (error) {
      if (current !== request) return
      incomplete.value = true
      console.error(error)
    }
  })
}

let observer: IntersectionObserver
const resizing = new ResizeObserver(() => {
  shownWidth.value = box.value!.clientWidth
  if (visible) draw()
})

onMounted(() => {
  addFields()
  // The list of pages scrolls, so a margin around the window has no effect.
  const options = { root: box.value!.parentElement, rootMargin: '600px' }
  observer = new IntersectionObserver((changes) => {
    visible = changes.at(-1)!.isIntersecting
    draw()
  }, options)
  observer.observe(box.value!)
  resizing.observe(box.value!)
})
onBeforeUnmount(() => {
  active = false
  request++
  observer.disconnect()
  resizing.disconnect()
})
</script>

<template>
  <div
    ref="box"
    class="page"
    :style="{ aspectRatio: size.width / size.height, '--total-scale-factor': shownWidth / size.width }"
  >
    <canvas ref="canvas" role="img" :aria-label="t.page(index + 1)"></canvas>
    <div ref="layer" class="layer" translate="no" spellcheck="false" writingsuggestions="false"></div>
    <span v-if="incomplete" class="incomplete">{{ t.pageIncomplete }}</span>
  </div>
</template>

<style scoped>
.page {
  position: relative;
  flex: none;
  /* Narrower than this, the fields are too small to use. */
  min-width: 34rem;
  overflow: hidden;
  background: #fff;
  /* A contrast theme removes shadows, but not this. */
  outline: 1px solid var(--line);

  /* The size of the layer is rounded down to a multiple of these. */
  --scale-round-x: 1px;
  --scale-round-y: 1px;
}

canvas {
  position: absolute;
  width: 100%;
  height: 100%;
}

/* PDF.js makes the fields, for a page that is not turned. */
.layer {
  position: absolute;
  top: 0;
  left: 0;
  color-scheme: only light;
  transform-origin: 0 0;
}

.layer[data-main-rotation='90'] {
  transform: rotate(90deg) translateY(-100%);
}

.layer[data-main-rotation='180'] {
  transform: rotate(180deg) translate(-100%, -100%);
}

.layer[data-main-rotation='270'] {
  transform: rotate(270deg) translateX(-100%);
}

.layer :deep(section) {
  position: absolute;
  box-sizing: border-box;
  transform-origin: 0 0;
}

.layer :deep(:is(input, textarea, select)) {
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0 2px;
  border: 1px solid #5b6ee0;
  border-radius: 0;
  background-color: #eef1ff;
  font: calc(9px * var(--total-scale-factor)) sans-serif;
  vertical-align: top;
}

.layer :deep(:is(input, textarea, select):required) {
  border: 2px solid #c02626;
}

.layer :deep(:is(input, textarea, select):disabled) {
  border-color: transparent;
  background: none;
}

/* The drawing has the box both empty and checked, so this has to cover it. */
.layer :deep(.buttonWidgetAnnotation) {
  container-type: size;
  background: #fff;
}

.layer :deep(.buttonWidgetAnnotation input) {
  display: grid;
  place-content: center;
  padding: 0;
  appearance: none;
  color: #000;
  font: 80cqmin/1 sans-serif;
}

.layer :deep(.radioButton input) {
  border-radius: 50%;
}

.layer :deep(input[type='checkbox']:checked)::before {
  content: '\2713';
}

.layer :deep(input[type='radio']:checked)::before {
  content: '\25cf';
}

.layer :deep(textarea) {
  resize: none;
}

.layer :deep(.comb) {
  padding-inline: 0;
  font-family: monospace;
  letter-spacing: calc(var(--comb-width) - 1ch);
}
.incomplete {
  position: absolute;
  inset: auto 0 0;
  padding: 0.25rem;
  background: #fff;
  color: #000;
  font-size: 0.75rem;
  line-height: 1.2;
  text-align: center;
}
</style>
