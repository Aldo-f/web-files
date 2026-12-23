interface Options {
  signal?: AbortSignal
  mode?: 'shared' | 'exclusive'
  ifAvailable?: boolean
}

type Action = (lock: object | null) => Promise<unknown>

/** The part of the Web Locks API that the app uses. Node.js 22 doesn't have it. */
export function fakeLocks() {
  const turns: { name: string; mode: string; done: Promise<unknown> }[] = []
  return {
    async request(name: string, { signal, mode = 'exclusive', ifAvailable }: Options, action: Action) {
      const before = turns.filter(
        (turn) => turn.name === name && (mode === 'exclusive' || turn.mode === 'exclusive'),
      )
      if (ifAvailable && before.length) return action(null)
      const result = (async () => {
        await Promise.all(before.map(({ done }) => done))
        signal?.throwIfAborted()
        return action({})
      })()
      const turn = { name, mode, done: result.catch(() => {}) }
      turns.push(turn)
      try {
        return await result
      } finally {
        turns.splice(turns.indexOf(turn), 1)
      }
    },
  }
}
