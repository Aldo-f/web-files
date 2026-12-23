/// <reference types="vite/client" />

// File System Access API members that TypeScript's DOM library does not include yet.
type FileAccessMode = 'read' | 'readwrite'

interface FileSystemHandle {
  queryPermission(descriptor?: { mode?: FileAccessMode }): Promise<PermissionState>
  requestPermission(descriptor?: { mode?: FileAccessMode }): Promise<PermissionState>
}

interface Window {
  showDirectoryPicker?(options?: {
    id?: string
    mode?: FileAccessMode
  }): Promise<FileSystemDirectoryHandle>
  showSaveFilePicker?(options?: {
    id?: string
    startIn?: 'downloads'
    suggestedName?: string
  }): Promise<FileSystemFileHandle>
}

declare module '*.wasm?url&inline' {
  const url: string
  export default url
}
