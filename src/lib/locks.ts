/** Runs one action at a time for this name, also when another tab wants to do the same. */
export async function withLock<T>(name: string, action: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  // Browsers leave out locks on a plain http address.
  if (!globalThis.navigator?.locks) return action()
  return navigator.locks.request(`web-files ${name}`, { signal }, action)
}
