const PREFIX = 'web-files'

/** Runs one action at a time for this name, also when another tab wants to do the same. */
export async function withLock<T>(name: string, action: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  // Browsers leave out locks on a plain http address.
  if (!globalThis.navigator?.locks) return action()
  return navigator.locks.request(`${PREFIX} ${name}`, { signal }, action)
}

/** Shows other tabs that this name is in use, until the returned function is called or the tab closes. */
export async function markInUse(name: string, signal?: AbortSignal): Promise<() => void> {
  if (!globalThis.navigator?.locks) return () => {}
  return new Promise((resolve, reject) => {
    const hold = () => new Promise<void>((release) => resolve(release))
    navigator.locks.request(`${PREFIX} ${name}`, { mode: 'shared', signal }, hold).catch(reject)
  })
}

/** Returns null without doing anything when a tab uses this name. */
export async function whenUnused<T>(name: string, action: () => Promise<T>): Promise<T | null> {
  if (!globalThis.navigator?.locks) return action()
  const options = { ifAvailable: true }
  return navigator.locks.request(`${PREFIX} ${name}`, options, async (lock) => (lock ? action() : null))
}

/** Waits until no other tab uses this name, and keeps it until the returned function is called or the tab closes. */
export async function claim(name: string, signal?: AbortSignal): Promise<() => void> {
  return new Promise((resolve, reject) => {
    const hold = () => new Promise<void>((release) => resolve(release))
    navigator.locks.request(`${PREFIX} ${name}`, { signal }, hold).catch(reject)
  })
}
