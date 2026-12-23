// The build fills in the version and the list of files. See vite.config.ts.
const PREFIX = 'web-files-'
const CACHE = `${PREFIX}__VERSION__`
const FILES = ['__FILES__']
const PATIENCE = 3000
/** Files are the same for everyone, whatever headers the server says they depend on. */
const ANY = { ignoreVary: true }

self.addEventListener('install', (event) => {
  event.waitUntil(store().then(() => self.skipWaiting()))
})

async function store() {
  const isNew = !(await caches.has(CACHE))
  const cache = await caches.open(CACHE)
  try {
    // Skip the browser's own cache, so old files never end up in a new version.
    await cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' })))
  } catch (error) {
    // An empty cache would count as the previous version, and push out the one in use.
    if (isNew) await caches.delete(CACHE)
    throw error
  }
}

self.addEventListener('activate', (event) => {
  event.waitUntil(removeOldVersions().then(() => self.clients.claim()))
})

/** Keeps the previous version too, for tabs that still run it and load parts later. */
async function removeOldVersions() {
  const versions = (await caches.keys()).filter((name) => name.startsWith(PREFIX) && name !== CACHE)
  const sizes = await Promise.all(
    versions.map(async (name) => (await (await caches.open(name)).keys()).length),
  )
  // An earlier failed update can have left an empty one.
  const previous = versions.findLast((_, index) => sizes[index])
  await Promise.all(versions.filter((name) => name !== previous).map((name) => caches.delete(name)))
}

/** The newest page when there is a quick connection, else the stored one. */
async function page(request) {
  const stored = await (await caches.open(CACHE)).match('./', ANY)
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
