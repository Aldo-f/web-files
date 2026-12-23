// The build fills in the version and the list of files. See vite.config.ts.
const PREFIX = 'web-files-'
const CACHE = `${PREFIX}__VERSION__`
const FILES = ['__FILES__']
const PATIENCE = 3000
/** Files are the same for everyone, whatever headers the server says they depend on. */
const ANY = { ignoreVary: true }

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // Skip the browser's own cache, so old files never end up in a new version.
      .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(removeOldVersions().then(() => self.clients.claim()))
})

/** Keeps the previous version too, for tabs that still run it and load parts later. */
async function removeOldVersions() {
  const versions = (await caches.keys()).filter((name) => name.startsWith(PREFIX) && name !== CACHE)
  await Promise.all(versions.slice(0, -1).map((name) => caches.delete(name)))
}

/** The newest page when there is a quick connection, else the stored one. */
async function page(request) {
  const cache = await caches.open(CACHE)
  const stored = (await cache.match(request, ANY)) ?? (await cache.match('./', ANY))
  try {
    const response = await fetch(request, { signal: AbortSignal.timeout(PATIENCE) })
    return response.ok || !stored ? response : stored
  } catch {
    return stored ?? Response.error()
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return
  event.respondWith(
    request.mode === 'navigate'
      ? page(request)
      : caches.match(request, ANY).then((stored) => stored ?? fetch(request)),
  )
})
