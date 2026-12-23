type Action = () => Promise<unknown>

/** The part of the Web Locks API that the app uses. Node.js 22 doesn't have it. */
export function fakeLocks() {
  const last = new Map<string, Promise<unknown>>()
  return {
    async request(name: string, { signal }: { signal?: AbortSignal }, action: Action) {
      const before = last.get(name)
      const turn = (async () => {
        await before?.catch(() => {})
        signal?.throwIfAborted()
        return action()
      })()
      last.set(name, turn)
      return turn
    },
  }
}
