/**
 * How some Asian fonts number their characters, as data addresses. In one file of their own:
 * they are many, and only a PDF that uses such a font needs them.
 */
export const CMAPS = import.meta.glob<string>('/node_modules/pdfjs-dist/cmaps/*.bcmap', {
  query: '?url&inline',
  import: 'default',
  eager: true,
})
