const PATIENCE = 60_000
/** The worker keeps the memory that it used, so it stops when nobody needs it. */
const IDLE = 20_000

type Failure = 'damaged' | 'slow'

/**
 * Lets one worker do its work one by one, because each piece needs a lot of memory.
 * What is urgent goes first.
 */
export function workerQueue<Request, Answer extends { status: string }>(load: () => Promise<{ default: new () => Worker }>) {
  let worker: Worker | null = null
  let idle: ReturnType<typeof setTimeout> | undefined

  function stop() {
    worker?.terminate()
    worker = null
  }

  async function ask(request: Request): Promise<Answer | { status: Failure }> {
    // Loaded only when needed, because it is large.
    const { default: OwnWorker } = await load()
    clearTimeout(idle)
    const active = (worker ??= new OwnWorker())
    let patience: ReturnType<typeof setTimeout> | undefined
    const answer = await new Promise<Answer | { status: Failure }>((resolve) => {
      active.onmessage = ({ data }: MessageEvent<Answer>) => resolve(data)
      active.onerror = () => resolve({ status: 'damaged' })
      patience = setTimeout(() => resolve({ status: 'slow' }), PATIENCE)
      active.postMessage(request)
    })
    clearTimeout(patience)
    // After a failure its memory can be full, or it is still busy.
    if (answer.status !== 'done') stop()
    else idle = setTimeout(stop, IDLE)
    return answer
  }

  const waiting: (() => Promise<void>)[] = []
  let isBusy = false

  async function work() {
    if (isBusy) return
    isBusy = true
    for (let next = waiting.shift(); next; next = waiting.shift()) await next()
    isBusy = false
  }

  return (request: Request, isUrgent: boolean) =>
    new Promise<Answer | { status: Failure }>((resolve, reject) => {
      const action = () => ask(request).then(resolve, reject)
      if (isUrgent) waiting.unshift(action)
      else waiting.push(action)
      work()
    })
}
