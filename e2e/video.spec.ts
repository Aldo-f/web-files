import { expect, openFiles, test, testFile } from './fixtures'
import { PICTURE } from './videoFiles'

// Recorded beforehand, because a computer without a sound device can't make sound for a test.
/** Half a second of a tone, without a picture. */
const SOUND =
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwEAAAAAAAHVEU2bdLlNu4tTq4QVSalmU6yBbk27i1OrhBZUrmtTrIGTTb' +
  'uLU6uEH0O2dVOsgddNu4xTq4QcU7trU6yCAcPsrgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrX' +
  'sYMPQkBEiYRDNWZmTYCGQ2hyb21lV0GGQ2hyb21lFlSua7+uvdeBAXPFh0LdxCAsu7mDgQKGhkFfT1BVU2Oik09wdXNIZWFkAQIAAIC7AAAAAA' +
  'DhjbWERzuAAJ+BAmJkgSAfQ7Z1AQAAAAAAAODngQCjw4EAAIAY4WCovQdaMye9iy5wzwfxErgccAoSYr1BAu0st9Ilzd2O2BCB4YjaquUQpThu' +
  'zQGciaSnDZ/YbLSBIFPxfiCjtIEAPYAY7bxtxaiPiazrToJG70oHXnQIvVYtXtaW+Ul4lxMcF3sMlKlQ/hMD/v4JpX+IIcCjrIEAeIAY7bxtxa' +
  'e5XQi6uhRIj3O9/Qx4u/Yq+1CzVqn2z7RqIR8z/HCAxayqo7KBALWAGO28bcWX0thQN6QNn4S7AFRPf1Pvtunk8P7rAoyO8pHv/Gk5luiBBYa7' +
  'd+UXQBxTu2uNu4uzgQC3hveBAfGB1w=='

test('says when it can only play the sound of a video', async ({ page }) => {
  await page.goto('./')
  await openFiles(
    page,
    testFile('sound.webm', Buffer.from(SOUND, 'base64')),
    testFile('picture.webm', Buffer.from(PICTURE, 'base64')),
  )
  const video = page.locator('video')
  const isReady = () => video.evaluate(({ error, readyState }: HTMLVideoElement) => !error && readyState >= 2)

  await page.getByRole('button', { name: 'sound.webm', exact: true }).click()
  await expect(page.getByText('can only play the sound')).toBeVisible()
  await expect(video).toHaveAttribute('controls')
  await expect.poll(isReady).toBe(true)

  await page.getByRole('button', { name: 'picture.webm', exact: true }).click()
  await expect(video).toHaveJSProperty('videoWidth', 64)
  await expect(page.getByText('can only play the sound')).toHaveCount(0)
})
