import pako from 'pako'

/**
 * The library for scans expects a page, and there is none in a worker. In the built site it can't load
 * the program for Deflate itself either. It has to find both before it starts.
 */
Object.assign(globalThis, { window: globalThis, pako })
