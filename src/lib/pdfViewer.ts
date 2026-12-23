/**
 * Whether the browser can show a PDF in the page. Without that, opening one downloads it instead.
 * WebKit on Linux says that it can, but its viewer stays very small under the security policy here.
 */
export function hasPdfViewer({ pdfViewerEnabled, userAgent }: Pick<Navigator, 'pdfViewerEnabled' | 'userAgent'> = navigator) {
  const isLinuxWebKit = /Linux|X11/.test(userAgent) && /AppleWebKit/.test(userAgent) && !/Chrom|Android/.test(userAgent)
  return pdfViewerEnabled !== false && !isLinuxWebKit
}
