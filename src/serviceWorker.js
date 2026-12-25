// The build fills in the version and the list of files. See vite.config.ts.
const { scope } = self.registration
/** Storage belongs to the whole address, so another copy of the site can be in it too. */
const PREFIX = `web-files:${new URL(scope).pathname}#`
/** Earlier versions didn't say which copy they are from. */
const OLD_NAME = /^web-files-\w+$/
const CACHE = `${PREFIX}__VERSION__`
const FILES = ['__FILES__']
/** Large, so these are only stored once someone needs them. */
const LATER = ['__LATER__']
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
    await keepLater(cache)
  } catch (error) {
    // An empty cache would count as the previous version, and push out the one in use.
    if (isNew) await caches.delete(CACHE)
    throw error
  }
}

/** What an earlier version already stored stays available, because its name says that it is the same. */
async function keepLater(cache) {
  for (const file of LATER) {
    const stored = await caches.match(file, ANY)
    if (stored) await cache.put(file, stored)
  }
}

/** Gets a file, and stores it when it is one of the large ones. */
async function load(request) {
  const response = await fetch(request)
  if (response.ok && LATER.some((file) => new URL(file, scope).href === request.url)) {
    const copy = response.clone()
    // Without room to store it, it still works with a connection.
    await caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {})
  }
  return response
}

self.addEventListener('activate', (event) => {
  event.waitUntil(removeOldVersions().then(() => self.clients.claim()))
})

/** Keeps the previous version too, for tabs that still run it and load parts later. */
async function removeOldVersions() {
  const found = await Promise.all(
    (await caches.keys()).map(async (name) => ({ name, pages: await (await caches.open(name)).keys() })),
  )
  const versions = found.filter(
    // The start page is always stored first.
    ({ name, pages }) => name.startsWith(PREFIX) || (OLD_NAME.test(name) && pages[0]?.url === scope),
  )
  // An earlier failed update can have left an empty one.
  const previous = versions.findLast(({ name, pages }) => name !== CACHE && pages.length)
  const unused = versions.filter((version) => version.name !== CACHE && version !== previous)
  await Promise.all(unused.map(({ name }) => caches.delete(name)))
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
      : caches.match(request, ANY).then((stored) => stored ?? load(request)),
  )
})
