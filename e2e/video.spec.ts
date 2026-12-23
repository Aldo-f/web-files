import { type Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'

/** Records a second of sound, or of a moving picture. */
async function record(page: Page, kind: 'sound' | 'picture'): Promise<Uint8Array> {
  const bytes = await page.evaluate(async (kind) => {
    const makeSound = async () => {
      const context = new AudioContext()
      await context.resume()
      const [tone, target] = [context.createOscillator(), context.createMediaStreamDestination()]
      tone.connect(target)
      tone.start()
      return target.stream
    }
    const makePicture = () => {
      const canvas = document.createElement('canvas')
      Object.assign(canvas, { width: 64, height: 48 })
      const context = canvas.getContext('2d')!
      let count = 0
      setInterval(() => {
        context.fillStyle = count++ % 2 ? 'red' : 'blue'
        context.fillRect(0, 0, 64, 48)
      }, 50)
      return canvas.captureStream()
    }
    const recorder = new MediaRecorder(kind === 'sound' ? await makeSound() : makePicture(), {
      mimeType: kind === 'sound' ? 'audio/webm' : 'video/webm',
    })
    const parts: Blob[] = []
    recorder.ondataavailable = ({ data }) => parts.push(data)
    recorder.start()
    setTimeout(() => recorder.stop(), 1000)
    await new Promise((resolve) => (recorder.onstop = resolve))
    return [...new Uint8Array(await new Blob(parts).arrayBuffer())]
  }, kind)
  return new Uint8Array(bytes)
}

test('says when it can only play the sound of a video', async ({ page }) => {
  await page.goto('./')
  // A browser only makes sound after a click.
  await page.locator('h1').first().click()
  const [sound, picture] = [await record(page, 'sound'), await record(page, 'picture')]
  await openFiles(page, testFile('sound.webm', sound), testFile('picture.webm', picture))

  await page.getByRole('button', { name: 'sound.webm', exact: true }).click()
  await expect(page.getByText('can only play the sound')).toBeVisible()
  await page.locator('video').evaluate((video: HTMLVideoElement) => video.play())
  await expect.poll(() => page.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime)).toBeGreaterThan(0)

  await page.getByRole('button', { name: 'picture.webm', exact: true }).click()
  await expect(page.locator('video')).toHaveJSProperty('videoWidth', 64)
  await expect(page.getByText('can only play the sound')).toHaveCount(0)
})
