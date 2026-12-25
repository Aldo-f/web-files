import { doSheetWork, type SheetRequest } from './sheetWork'

self.onmessage = async ({ data }: MessageEvent<SheetRequest>) => self.postMessage(await doSheetWork(data))
