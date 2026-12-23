// The app follows the browser, and Node takes over the region of the PC. Without this,
// sizes and dates look different on a Belgian PC than in CI.
Object.defineProperty(navigator, 'languages', { value: ['en-US'], configurable: true })
