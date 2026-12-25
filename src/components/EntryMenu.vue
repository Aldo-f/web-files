<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue'
import type { EntryAction } from '@/composables/useEntryActions'
import { t } from '@/i18n'

const props = defineProps<{
  name: string
  count: number
  actions: EntryAction[]
  /** Where the menu starts, in the window. */
  x: number
  y: number
  /** Whether the browser refuses changes in this folder. */
  blocked?: boolean
}>()
/** `close` says whether focus goes back to the file. */
const emit = defineEmits<{ close: [isBack: boolean]; run: [action: EntryAction] }>()

const SECTIONS: EntryAction['id'][][] = [
  ['open', 'join', 'openArchive', 'restore', 'extract', 'download', 'pdf'],
  ['copy', 'move', 'rename', 'compare', 'convert', 'details', 'zip'],
  ['delete'],
]
const sections = computed(() =>
  SECTIONS.map((ids) => ids.flatMap((id) => props.actions.find((action) => action.id === id) ?? [])).filter(
    (actions) => actions.length,
  ),
)

const MARGIN = 8
const menu = useTemplateRef('menu')
const shade = useTemplateRef('shade')
const place = ref({ left: '0px', top: '0px' })

/** Goes to the other side of the pointer, or moves up, when there is no room. */
function findPlace() {
  const { width, height } = menu.value!.getBoundingClientRect()
  const [roomX, roomY] = [document.documentElement.clientWidth - MARGIN, window.innerHeight - MARGIN]
  const left = props.x + width > roomX ? props.x - width : props.x
  const top = props.y + height > roomY ? roomY - height : props.y
  place.value = { left: `${Math.max(MARGIN, left)}px`, top: `${Math.max(MARGIN, top)}px` }
}

const items = () => [...menu.value!.querySelectorAll<HTMLButtonElement>('[role=menuitem]:not(:disabled)')]

const STEPS: Record<string, (from: number, count: number) => number> = {
  ArrowDown: (from, count) => (from + 1) % count,
  ArrowUp: (from, count) => (from - 1 + count) % count,
  Home: () => 0,
  End: (_, count) => count - 1,
}

function keydown(event: KeyboardEvent) {
  const { key } = event
  if (key === 'Escape' || key === 'Tab') emit('close', true)
  else if (STEPS[key]) {
    const all = items()
    const from = all.indexOf(document.activeElement as HTMLButtonElement)
    all[STEPS[key](from, all.length)]?.focus()
  } else return
  event.preventDefault()
}

const closeOutside = ({ target }: Event) => {
  // The shade waits for the whole tap, which would otherwise also open what is under it.
  if (target !== shade.value && !menu.value?.contains(target as Node)) emit('close', false)
}
const close = () => emit('close', false)

onMounted(async () => {
  // Above everything else on the page. Older browsers don't know it, and then its place is enough.
  menu.value!.showPopover?.()
  findPlace()
  await nextTick()
  items()[0]?.focus()
  document.addEventListener('pointerdown', closeOutside)
  document.addEventListener('scroll', closeOutside, true)
  window.addEventListener('resize', close)
  window.addEventListener('blur', close)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', closeOutside)
  document.removeEventListener('scroll', closeOutside, true)
  window.removeEventListener('resize', close)
  window.removeEventListener('blur', close)
})
</script>

<template>
  <!-- The list scrolls and has its own place on the page, and both would hold the menu. -->
  <Teleport to="main">
    <div ref="shade" class="shade" @click="close"></div>
    <div ref="menu" class="menu" popover="manual" :style="place" @keydown="keydown" @contextmenu.prevent>
      <p v-if="count > 1" aria-hidden="true">{{ t.selectedCount(count) }}</p>
      <div role="menu" :aria-label="count > 1 ? t.selectedCount(count) : t.actionsFor(name)">
        <template v-for="(actions, index) in sections" :key="index">
          <hr v-if="index" />
          <button
            v-for="action in actions"
            :key="action.id"
            type="button"
            role="menuitem"
            tabindex="-1"
            :disabled="blocked && action.changes"
            @click="emit('run', action)"
          >
            <component :is="action.icon" aria-hidden="true" />
            <span>{{ action.label }}</span>
            <kbd v-if="action.key" aria-hidden="true">{{ action.key }}</kbd>
          </button>
        </template>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.menu {
  position: fixed;
  z-index: 4;
  inset: auto;
  min-width: 13rem;
  max-width: calc(100vw - 1rem);
  max-height: calc(100dvh - 1rem);
  margin: 0;
  padding: 0.25rem;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
  color: var(--text);
  box-shadow: 0 6px 20px rgb(0 0 0 / 0.18);
}

.shade {
  display: none;
  position: fixed;
  z-index: 4;
  inset: 0;
  background: rgb(0 0 0 / 0.35);
}

p {
  padding: 0.375rem 0.625rem;
  font-weight: 600;
}

hr {
  margin: 0.25rem 0;
  border: 0;
  border-block-start: 1px solid var(--line);
}

button {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  width: 100%;
  min-height: 2.25rem;
  padding: 0.25rem 0.625rem;
  border: 0;
  border-radius: var(--radius);
  background: none;
  text-align: start;
}

button:hover:not(:disabled),
button:focus-visible {
  background: var(--hover);
}

button:focus-visible {
  outline-offset: -2px;
}

svg {
  flex: none;
  width: 1.125rem;
  height: 1.125rem;
}

span {
  flex: 1;
}

kbd {
  color: var(--muted);
  font: inherit;
  font-size: 0.8125rem;
}

/* A sheet at the bottom, within reach of a thumb. */
@media (max-width: 48rem) {
  .menu {
    inset: auto 0 0 !important;
    width: auto;
    max-width: none;
    max-height: 80dvh;
    padding: 0.5rem 0.5rem max(0.5rem, env(safe-area-inset-bottom));
    border-width: 1px 0 0;
    border-radius: 10px 10px 0 0;
    box-shadow: none;
  }

  .shade {
    display: block;
  }

  button {
    min-height: 2.75rem;
  }
}
</style>
