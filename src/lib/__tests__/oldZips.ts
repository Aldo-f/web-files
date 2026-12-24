/**
 * Zips with the older encryption, one file a.txt and the password "pass". `guess` is a wrong
 * password that the quick check of this encryption accepts, as 1 in 256 does.
 */
export const OLD_ZIPS = [
  {
    kind: 'stored',
    guess: 'w134',
    base64:
      'UEsDBBQAAQAAAAAAIVrsGiEiFwAAAAsAAAAFAAAAYS50eHQ+eZHuGloZ9DyMQIY/Mm4vBxrKPgVi/FBLAQIUABQA' +
      'AQAAAAAAIVrsGiEiFwAAAAsAAAAFAAAAAAAAAAAAAAAAAAAAAABhLnR4dFBLBQYAAAAAAQABADMAAAA6AAAAAAA=',
  },
  {
    kind: 'compressed',
    guess: 'w134',
    base64:
      'UEsDBBQAAQAIAAAAIVrCnV7aSgAAACEBAAAFAAAAYS50eHQ+eZHuGloZ9DyMQH6FO4HQqp0lfEWO7eZ0yBvl9XNo' +
      '8JRvXMTOsgPioRGe6kSEcWFkbRpaht8UNakufILjqEYjmFCkLKZ654V84VBLAQIUABQAAQAIAAAAIVrCnV7aSgAA' +
      'ACEBAAAFAAAAAAAAAAAAAAAAAAAAAABhLnR4dFBLBQYAAAAAAQABADMAAABtAAAAAAA=',
  },
]

export const oldZipFile = ({ base64 }: { base64: string }) => new File([Buffer.from(base64, 'base64')], 'old.zip')
