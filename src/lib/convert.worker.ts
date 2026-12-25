import { convert, type ConvertRequest } from './convert'

self.onmessage = async ({ data }: MessageEvent<ConvertRequest>) => self.postMessage(await convert(data))
