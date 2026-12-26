/** Only what Web Files uses of the file system in memory. */
export interface FileSystem {
  isFile(mode: number): boolean
  isDir(mode: number): boolean
  mkdir(path: string): void
  symlink(oldPath: string, newPath: string): void
  readdir(path: string): string[]
  unlink(path: string): void
  lstat(path: string): { mode: number; mtime: Date }
  utime(path: string, accessed: number, modified: number): void
  open(path: string, flags: string): object
  close(stream: object): void
  read(stream: object, buffer: ArrayBufferView, offset: number, length: number, position?: number): number
  write(stream: object, buffer: ArrayBufferView, offset: number, length: number, position?: number, canOwn?: boolean): number
  readFile(path: string): Uint8Array<ArrayBuffer>
  writeFile(path: string, data: string | ArrayBufferView): void
  chdir(path: string): void
}

export interface SevenZipModule {
  FS: FileSystem
  /** Gives the exit code. */
  callMain(args: string[]): number
}

export interface SevenZipOptions {
  wasmBinary?: ArrayBuffer
  locateFile?(name: string): string
  print?(line: string): void
  printErr?(line: string): void
}

export default function SevenZip(options?: SevenZipOptions): Promise<SevenZipModule>
