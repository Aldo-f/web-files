import { ref, watch } from 'vue'
import { useFiles } from './useFiles'
import { useListOrder } from './useListOrder'

const { opened, open, remove } = useFiles()
const { neighbors } = useListOrder()

/** The open file has the whole window, without the list. */
const isLarge = ref(false)
let isDeleting = false

/** Goes on with the next file, so someone can look through many files. */
async function deleteOpened() {
  const file = opened.value
  if (!file) return
  const { previous, next } = neighbors.value
  isDeleting = true
  await remove([file]).finally(() => (isDeleting = false))
  if (opened.value) return
  const other = next ?? previous
  if (other) await open(other)
  if (!opened.value) isLarge.value = false
}

watch(opened, (file) => {
  if (!file && !isDeleting) isLarge.value = false
})

export const useLargeView = () => ({ isLarge, deleteOpened })
