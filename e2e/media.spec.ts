import { chooseAction, expect, openFiles, test, testFile } from './fixtures'
import { PICTURE } from './videoFiles'

/** A short tone in an Ogg file with Opus, as WhatsApp sends voice messages. */
const VOICE =
  'T2dnUwACAAAAAAAAAAABAAAAAAAAAJqRqaEBE09wdXNIZWFkAQIAAIC7AAAAAABPZ2dTAAAAAAAAAAAAAAEAAAABAAAA/p6v3gEUT3B1c1RhZ3ME' +
  'AAAAdGVzdAAAAABPZ2dTAAQALQAAAAAAAAEAAAACAAAA+8d+awQ/MCguGOFgqL0HWjMnvYsucM8H8RK4HHAKEmK9QQLtLLfSJc3djtgQgeGI2qrl' +
  'EKU4bs0BnImkpw2f2Gy0gSBT8X4gGO28bcWoj4ms606CRu9KB150CL1WLV7WlvlJeJcTHBd7DJSpUP4TA/7+CaV/iCHAGO28bcWnuV0IuroUSI9z' +
  'vf0MeLv2KvtQs1ap9s+0aiEfM/xwgMWsqhjtvG3Fl9LYUDekDZ+EuwBUT39T77bp5PD+6wKMjvKR7/xpOZbogQWGu3flF0A='

/** The video, with the name of a codec for its sound in a part that is empty. Browsers skip that part. */
function withSound(codec: string) {
  const film = Buffer.from(PICTURE, 'base64')
  const start = film.indexOf(Buffer.alloc(codec.length + 20))
  film.set([0x86, 0x80 + codec.length, ...Buffer.from(codec)], start + 10)
  return film
}

test('plays a voice message', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, ...['voice.opus', 'voice.oga'].map((name) => testFile(name, Buffer.from(VOICE, 'base64'))))
  for (const name of ['voice.opus', 'voice.oga']) {
    await page.getByRole('button', { name, exact: true }).click()
    const audio = page.locator('audio')
    await expect.poll(() => audio.evaluate(({ error, readyState, duration }: HTMLAudioElement) => !error && readyState >= 1 && duration > 0)).toBe(true)
  }
})

test('turns and saves a .jfif, and puts it in a PDF', async ({ page }) => {
  await page.goto('./')
  const photo = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    Object.assign(canvas, { width: 60, height: 40 })
    canvas.getContext('2d')!.fillRect(0, 0, 60, 40)
    return canvas.toDataURL('image/jpeg').split(',')[1]!
  })
  await openFiles(page, testFile('photo.jfif', Buffer.from(photo, 'base64')), testFile('other.txt', 'text'))
  await page.getByRole('button', { name: 'photo.jfif', exact: true }).click()
  await page.getByRole('button', { name: 'Rotate right' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved photo.jfif in the working copy.')).toBeVisible()
  await expect(page.locator('.stage img')).toHaveJSProperty('naturalWidth', 40)

  await page.getByRole('checkbox', { name: 'Select photo.jfif' }).check()
  await chooseAction(page, 'Create PDF')
  await page.getByRole('dialog').getByRole('button', { name: 'Create PDF' }).click()
  await expect(page.getByText('Created photo.pdf.')).toBeVisible()
})

test('says that the sound of an .mkv can’t be played', async ({ page }) => {
  await page.goto('./')
  const sound = await page.evaluate(() => !!document.createElement('audio').canPlayType('audio/mp4; codecs="ac-3"'))
  test.skip(sound, 'This browser can play the sound')
  await openFiles(page, testFile('film.mkv', withSound('A_AC3')), testFile('silent.mkv', Buffer.from(PICTURE, 'base64')))
  await page.getByRole('button', { name: 'film.mkv', exact: true }).click()
  await expect(page.locator('video')).toHaveJSProperty('videoWidth', 64)
  await expect(page.getByText('can’t play the sound of this video')).toBeVisible()
  await page.getByRole('button', { name: 'silent.mkv', exact: true }).click()
  await expect(page.locator('video')).toHaveJSProperty('videoWidth', 64)
  await expect(page.getByText('can’t play the sound of this video')).toHaveCount(0)
})
