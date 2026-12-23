import { canRunScripts } from './preview'

export function download(file: File) {
  // Without its type, the browser never treats the address as a page of this site.
  const content = canRunScripts(file.type) ? file.slice(0, file.size, 'application/octet-stream') : file
  const url = URL.createObjectURL(content)
  const link = document.createElement('a')
  link.href = url
  link.download = file.name
  link.click()
  // The browser needs the address until it has started the download.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
