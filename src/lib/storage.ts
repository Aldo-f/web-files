/** Remembers picked folders in this browser. Only references are stored, not files. */
export interface SavedFolder {
  id: string
  handle: FileSystemDirectoryHandle
  /** The name in the list, when that isn't the name of the folder. */
  label?: string
}

const STORE = 'folders'

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('web-files', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function run<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const database = await openDatabase()
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE, mode)
      const request = action(transaction.objectStore(STORE))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = () => reject(transaction.error)
      transaction.onerror = () => reject(transaction.error)
    })
  } finally {
    database.close()
  }
}

/** Forgets the added folders and the settings. Other pages of this address keep theirs. */
export async function clearStorage() {
  for (const key of Object.keys(localStorage)) if (key.startsWith('web-files')) localStorage.removeItem(key)
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase('web-files')
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  })
}

export const loadFolders = () => run<SavedFolder[]>('readonly', (store) => store.getAll())
export const saveFolder = (folder: SavedFolder) => run('readwrite', (store) => store.put(folder))
export const forgetFolder = (id: string) => run('readwrite', (store) => store.delete(id))
