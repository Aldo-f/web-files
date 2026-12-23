/** Errors from parts of the site that could not be loaded. */
const failures = new WeakSet<object>()

/**
 * Large parts load when they are first used. After an update they can be gone from the server,
 * while a tab with the older version is still open.
 */
export function onMissingPart(report: () => void) {
  const missing = ({ payload }: VitePreloadErrorEvent) => {
    failures.add(payload)
    report()
  }
  window.addEventListener('vite:preloadError', missing)
  return () => window.removeEventListener('vite:preloadError', missing)
}

export const isMissingPart = (error: unknown) => error instanceof Error && failures.has(error)
