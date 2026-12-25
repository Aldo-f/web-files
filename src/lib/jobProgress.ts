import type { Progress } from './operations'
import type { Total } from './totals'

export interface JobState extends Progress {
  bytes: number
  total: Total | null
  /** From 0 to 1, or null when it isn't known how much there is to do. */
  part: number | null
  /** Milliseconds, once that can be told. */
  left: number | null
}

export const NO_PROGRESS: JobState = { name: '', files: 0, bytes: 0, total: null, part: null, left: null }

/** Milliseconds. Showing every file would take longer than the work itself. */
const UPDATE_EVERY = 100
const LEFT_EVERY = 5000
/** Each file takes time too, also a small one. In bytes. */
const FILE_WEIGHT = 256 * 1024

function partOf({ files, bytes, total }: JobState): number | null {
  // One item without a size only goes from nothing to everything.
  if (!total || (total.files <= 1 && !total.bytes)) return null
  if (total.bytes === null) return Math.min(files / total.files, 1)
  const weigh = (size: number, count: number) => size + count * FILE_WEIGHT
  return Math.min(weigh(bytes, files) / weigh(total.bytes, total.files), 1)
}

/** Puts together what a job tells, and shows it now and then. */
export class JobProgress {
  private state = NO_PROGRESS
  private readonly started = performance.now()
  private shown = -Infinity
  private estimated = performance.now()
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly show: (state: JobState) => void) {}

  report({ name, files }: Progress) {
    this.change({ name, files })
  }

  addBytes(count: number) {
    this.change({ bytes: this.state.bytes + count })
  }

  setTotal(total: Total) {
    this.change({ total })
  }

  /** The bar is full before the result shows. */
  finish(isWhole: boolean) {
    const { total, files, bytes, part } = this.state
    if (part === null || !total) return
    const all = isWhole ? { files: total.files, bytes: total.bytes ?? bytes } : { files, bytes }
    this.state = { ...this.state, ...all, part: 1, left: null }
    this.showNow()
  }

  stop() {
    clearTimeout(this.timer)
  }

  private change(changes: Partial<JobState>) {
    const next = { ...this.state, ...changes }
    const part = partOf(next)
    // It never goes back, also not when a file is done again.
    this.state = { ...next, part: part === null ? null : Math.max(part, this.state.part ?? 0) }
    const wait = this.shown + UPDATE_EVERY - performance.now()
    if (wait <= 0) this.showNow()
    else this.timer ??= setTimeout(() => this.showNow(), wait)
  }

  private showNow() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.shown = performance.now()
    this.estimate()
    this.show(this.state)
  }

  private estimate() {
    const { part } = this.state
    if (!part || part === 1 || this.shown - this.estimated < LEFT_EVERY) return
    this.estimated = this.shown
    this.state = { ...this.state, left: ((this.shown - this.started) * (1 - part)) / part }
  }
}
