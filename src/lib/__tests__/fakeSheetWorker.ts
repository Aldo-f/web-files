import { doSheetWork, type SheetRequest } from '../sheetWork'

/** Does the same work without a worker, which doesn't exist in these tests. */
export default class FakeSheetWorker {
  static ended = 0
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror = null

  async postMessage(request: SheetRequest) {
    const data = await doSheetWork(request)
    this.onmessage?.({ data })
  }

  terminate() {
    this.onmessage = null
    FakeSheetWorker.ended++
  }
}
