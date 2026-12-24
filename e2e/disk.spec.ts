import type { Page } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { expect, openFiles, test, testFile } from './fixtures'

test.skip(({ browserName }) => browserName !== 'chromium', 'Only Chrome and Edge can add a folder')

/** The browser's private folder stands in for a picked one, because tests can't use the picker. */
async function openDisk(page: Page) {
  await page.addInitScript(() => {
    Object.assign(window, { showDirectoryPicker: () => navigator.storage.getDirectory() })
  })
  await page.goto('./')
}

/** For a test about copying, which is what other browsers do. */
const turnOffMove = (page: Page) =>
  page.evaluate(() => void Reflect.deleteProperty(FileSystemFileHandle.prototype, 'move'))

async function writeFiles(page: Page, files: Record<string, string>) {
  await page.evaluate(async (contents) => {
    for (const [path, content] of Object.entries(contents)) {
      const parts = path.split('/')
      const name = parts.pop()!
      let folder = await navigator.storage.getDirectory()
      for (const part of parts) folder = await folder.getDirectoryHandle(part, { create: true })
      const writable = await (await folder.getFileHandle(name, { create: true })).createWritable()
      await writable.write(content)
      await writable.close()
    }
  }, files)
}

const readFolder = (page: Page, name: string) =>
  page.evaluate(async (folderName) => {
    const root = await navigator.storage.getDirectory()
    const contents: string[] = []
    const folder = await root.getDirectoryHandle(folderName, { create: true })
    for await (const child of folder.values()) {
      if (child.kind === 'file') contents.push(await (await (child as FileSystemFileHandle).getFile()).text())
    }
    return contents.sort()
  }, name)

test('two tabs that move the same names to one folder keep every file', async ({ page, context }) => {
  const other = await context.newPage()
  await Promise.all([openDisk(page), openDisk(other)])
  const names = Array.from({ length: 30 }, (_, index) => `f${index}.txt`)
  const files = ['one', 'two'].flatMap((folder) => names.map((name) => [`${folder}/${name}`, `${folder} ${name}`]))
  await writeFiles(page, { ...Object.fromEntries(files), 'dst/keep.txt': 'keep' })

  const prepare = async (tab: Page, source: string) => {
    await tab.getByRole('button', { name: 'Add folder' }).first().click()
    await tab.getByRole('button', { name: source, exact: true }).click()
    await tab.getByRole('checkbox', { name: 'Select all' }).check()
    await tab.getByRole('button', { name: 'Move to' }).click()
    const dialog = tab.getByRole('dialog')
    await dialog.getByRole('list').getByRole('button').first().click()
    await dialog.getByRole('button', { name: 'dst', exact: true }).click()
    return dialog.getByRole('button', { name: 'Move here' })
  }
  const confirms = [await prepare(page, 'one'), await prepare(other, 'two')]
  await Promise.all(confirms.map((confirm) => confirm.click()))
  for (const tab of [page, other]) await expect(tab.getByText('Moved 30 items to “dst”.')).toBeVisible()

  expect(await readFolder(page, 'dst')).toEqual(['keep', ...files.map(([, content]) => content)].sort())
  expect(await readFolder(page, 'one')).toEqual([])
  expect(await readFolder(page, 'two')).toEqual([])
})

test('writes a new zip to a folder on disk', async ({ page }) => {
  await openDisk(page)
  await writeFiles(page, { 'pack/a.txt': 'text a', 'pack/b.txt': 'text b' })
  await page.getByRole('button', { name: 'Add folder' }).first().click()
  await page.getByRole('checkbox', { name: 'Select all' }).check()
  await page.getByRole('button', { name: 'Create zip' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Create zip' }).click()
  await page.getByRole('button', { name: 'pack.zip', exact: true }).click()
  await page.getByRole('button', { name: 'pack', exact: true }).last().click()
  await expect(page.getByRole('button', { name: 'b.txt', exact: true })).toBeVisible()
})

test('Stop during a rename leaves the folder as it was', async ({ page }) => {
  await openDisk(page)
  await turnOffMove(page)
  await writeFiles(page, { 'Photos/1.txt': 'one', 'Photos/2.txt': 'two' })
  await page.evaluate(() => {
    const original = FileSystemFileHandle.prototype.createWritable
    FileSystemFileHandle.prototype.createWritable = async function (options) {
      if (this.name === '2.txt') await new Promise((done) => setTimeout(done, 1500))
      return original.call(this, options)
    }
  })
  await page.getByRole('button', { name: 'Add folder' }).first().click()
  await page.getByRole('checkbox', { name: 'Select Photos' }).check()
  await page.getByRole('button', { name: 'Rename' }).first().click()
  await page.getByRole('textbox', { name: 'New name' }).fill('Pics')
  await page.getByRole('dialog').getByRole('button', { name: 'Rename' }).click()
  await expect(page.getByText('Pics/2.txt')).toBeVisible()
  await page.getByRole('button', { name: 'Stop' }).click()
  await expect(page.getByText('Stopped.')).toBeVisible()

  await expect(page.getByRole('button', { name: 'Photos', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Pics', exact: true })).toHaveCount(0)
  expect(await readFolder(page, 'Photos')).toEqual(['one', 'two'])
})

test('a file that another program saves during a move stays, with its new contents', async ({ page }) => {
  await openDisk(page)
  await turnOffMove(page)
  await writeFiles(page, { 'doc.txt': 'x'.repeat(5_000_000), 'sub/other.txt': 'other' })
  await page.evaluate(() => {
    const original = FileSystemFileHandle.prototype.createWritable
    let isFirst = true
    FileSystemFileHandle.prototype.createWritable = async function (options) {
      if (isFirst) {
        isFirst = false
        const root = await navigator.storage.getDirectory()
        const program = await original.call(await root.getFileHandle('doc.txt'))
        await program.write('NEW VERSION')
        setTimeout(() => program.close(), 100)
        const writable = await original.call(this, options)
        const close = writable.close.bind(writable)
        writable.close = async () => {
          await new Promise((done) => setTimeout(done, 500))
          await close()
        }
        return writable
      }
      return original.call(this, options)
    }
  })
  await page.getByRole('button', { name: 'Add folder' }).first().click()
  await page.getByRole('checkbox', { name: 'Select doc.txt' }).check()
  await page.getByRole('button', { name: 'Move to' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('list').getByRole('button').first().click()
  await dialog.getByRole('button', { name: 'sub', exact: true }).click()
  await dialog.getByRole('button', { name: 'Move here' }).click()
  await expect(page.getByText('Another program changed it in the meantime.')).toBeVisible()

  expect(await readFolder(page, 'sub')).toEqual(['other'])
  const saved = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    return (await (await root.getFileHandle('doc.txt')).getFile()).slice(0, 11).text()
  })
  expect(saved).toBe('NEW VERSION')
})

async function makePdf(width: number) {
  const document = await PDFDocument.create()
  document.addPage([width, 200])
  return [...(await document.save())]
}

/** What another program would do. Reading the page's own copy of the file must still work. */
async function replaceFile(page: Page, name: string, contents: number[]) {
  await page.evaluate(
    async ([fileName, bytes]) => {
      const root = await navigator.storage.getDirectory()
      const writable = await (await root.getFileHandle(fileName, { create: true })).createWritable()
      await writable.write(new Uint8Array(bytes))
      await writable.close()
    },
    [name, contents] as const,
  )
}

const readFile = (page: Page, name: string) =>
  page.evaluate(async (fileName) => {
    const file = await (await (await navigator.storage.getDirectory()).getFileHandle(fileName)).getFile()
    return [...new Uint8Array(await file.arrayBuffer())]
  }, name)

const PICTURE = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADklEQVR4nGP4z8DwH4QBEfcD/ePF9e8AAAAASUVORK5CYII='

const kinds = [
  {
    name: 'note.txt',
    contents: async (value: number) => [...Buffer.from(`version ${value}`)],
    edit: (page: Page) => page.getByRole('textbox', { name: 'Contents of note.txt' }).fill('my edit'),
  },
  {
    name: 'photo.png',
    contents: async (value: number) => [...Buffer.from(PICTURE, 'base64'), ...Array(value).fill(0)],
    edit: (page: Page) => page.getByRole('button', { name: 'Rotate right' }).click(),
  },
  {
    name: 'paper.pdf',
    contents: makePdf,
    edit: async (page: Page) => {
      await page.getByRole('button', { name: 'Edit pages' }).click()
      await page.getByRole('button', { name: 'Page 1' }).click()
      await page.getByRole('button', { name: 'Rotate right' }).click()
    },
  },
]

for (const { name, contents, edit } of kinds) {
  test(`asks before saving ${name} over a newer version, and can keep both`, async ({ page }) => {
    await openDisk(page)
    await replaceFile(page, name, await contents(100))
    await page.getByRole('button', { name: 'Add folder' }).first().click()
    await page.getByRole('button', { name, exact: true }).click()
    await edit(page)
    const newer = await contents(300)
    await replaceFile(page, name, newer)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(page.getByText('Another program changed this file.')).toBeVisible()

    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByRole('heading', { name: `${name} changed on disk` })).toBeVisible()
    await page.getByRole('button', { name: 'Save as a copy' }).click()
    const copy = name.replace('.', ' (2).')
    await expect(page.getByText(`Saved ${copy}.`)).toBeVisible()
    expect(await readFile(page, name)).toEqual(newer)
    expect((await readFile(page, copy)).length).toBeGreaterThan(0)
  })
}

test('stops at once when the disk is gone, and shows at most 50 names', async ({ page }) => {
  await openDisk(page)
  await writeFiles(page, Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`stick/${index + 10}.txt`, 'x'])))
  await page.evaluate(() => {
    const disk = navigator.storage.getDirectory()
    Object.assign(window, { showDirectoryPicker: async () => (await disk).getDirectoryHandle('stick') })
    const removeEntry = FileSystemDirectoryHandle.prototype.removeEntry
    let calls = 0
    FileSystemDirectoryHandle.prototype.removeEntry = async function (name) {
      if (++calls === 4) await removeEntry.call(await disk, 'stick', { recursive: true })
      return removeEntry.call(this, name)
    }
  })
  await page.getByRole('button', { name: 'Add folder' }).first().click()
  await page.getByRole('checkbox', { name: 'Select all' }).check()
  await page.keyboard.press('Shift+Delete')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete permanently' }).click()

  const text = '“stick” is gone or can’t be reached. Check that the disk is connected. Items finished before that: 3.'
  const message = page.locator('.toast').filter({ hasText: text })
  await expect(message).toBeVisible()
  await expect(message.getByRole('listitem')).toHaveCount(51)
  await expect(message.getByRole('listitem').last()).toHaveText('And 7 more')
})

test('a folder that is gone does not look empty, and comes back with Try again', async ({ page }) => {
  await openDisk(page)
  await writeFiles(page, { 'USB/a.txt': 'a' })
  await page.evaluate(() => {
    const disk = navigator.storage.getDirectory()
    Object.assign(window, { showDirectoryPicker: async () => (await disk).getDirectoryHandle('USB') })
  })
  await page.getByRole('button', { name: 'Add folder' }).first().click()
  await expect(page.getByRole('button', { name: 'a.txt', exact: true })).toBeVisible()
  await page.evaluate(async () => {
    await (await navigator.storage.getDirectory()).removeEntry('USB', { recursive: true })
    window.dispatchEvent(new Event('focus'))
  })

  await expect(page.getByRole('alert')).toContainText('Can’t find “USB”')
  await expect(page.getByText('This folder is empty')).toHaveCount(0)
  await expect(page.getByText('Changes are made right away.')).toHaveCount(0)
  await expect(page.getByRole('searchbox')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'New folder' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Choose the folder again' })).toBeVisible()

  await page.getByRole('button', { name: 'Refresh' }).focus()
  await page.keyboard.press('Tab')
  const again = page.getByRole('button', { name: 'Try again' })
  await expect(again).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Can’t open “USB”.')).toBeVisible()
  await expect(again).toBeFocused()

  await writeFiles(page, { 'USB/a.txt': 'a' })
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: 'a.txt', exact: true })).toBeVisible()
  await expect(page.getByText('Can’t open “USB”.')).toHaveCount(0)

  await page.evaluate(async () => {
    await (await navigator.storage.getDirectory()).removeEntry('USB', { recursive: true })
    window.dispatchEvent(new Event('focus'))
  })
  await page.getByRole('button', { name: 'Remove from list', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^USB/ })).toHaveCount(0)
})

for (const reason of ['Stop', 'withdrawing access'] as const) {
  test(`${reason} ends a copy when the browser never answers a write`, async ({ page }) => {
    await openDisk(page)
    await writeFiles(page, { 'big.bin': 'x'.repeat(5_000_000), 'sub/other.txt': 'other' })
    await openFiles(page, testFile('note.txt', 'old'))
    await page.getByRole('textbox', { name: 'Contents of note.txt' }).fill('edited')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByText('Saved note.txt.')).toBeVisible()
    await page.evaluate(() => {
      FileSystemFileHandle.prototype.createWritable = async () =>
        new WritableStream({ write: () => new Promise(() => {}) }) as FileSystemWritableFileStream
    })

    await page.getByRole('button', { name: 'Add folder' }).first().click()
    await page.getByRole('checkbox', { name: 'Select big.bin' }).check()
    await page.getByRole('button', { name: 'Copy to' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('list').getByRole('button').first().click()
    await dialog.getByRole('button', { name: 'sub', exact: true }).click()
    await dialog.getByRole('button', { name: 'Copy here' }).click()
    const stop = page.getByRole('button', { name: 'Stop' })
    if (reason === 'Stop') {
      await stop.click()
      await expect(page.getByText('Stopped.')).toBeVisible({ timeout: 2500 })
    } else {
      await expect(stop).toBeVisible()
      await page.evaluate(() => (FileSystemHandle.prototype.queryPermission = async () => 'prompt'))
      await expect(page.getByText('The browser has no permission for this.')).toBeVisible()
    }
    await expect(stop).toHaveCount(0)
    expect(await readFolder(page, 'sub')).toEqual(['other'])

    await page.getByRole('button', { name: 'Opened files' }).first().click()
    await page.getByRole('button', { name: /^note\.txt/ }).click()
    await expect(page.getByRole('textbox', { name: 'Contents of note.txt' })).toHaveValue('edited')
  })
}

test('offers to remove an incomplete file, but not while another tab writes it', async ({ page, context }) => {
  const other = await context.newPage()
  await Promise.all([openDisk(page), openDisk(other)])
  await writeFiles(page, { 'big.bin': 'big', 'sub/empty.txt': '', 'sub/big.bin.crswap': 'half' })
  await page.evaluate(() => {
    FileSystemFileHandle.prototype.createWritable = async () =>
      new WritableStream({ write: () => new Promise(() => {}) }) as FileSystemWritableFileStream
  })
  await page.getByRole('button', { name: 'Add folder' }).first().click()
  await page.getByRole('checkbox', { name: 'Select big.bin' }).check()
  await page.getByRole('button', { name: 'Copy to' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('list').getByRole('button').first().click()
  await dialog.getByRole('button', { name: 'sub', exact: true }).click()
  await dialog.getByRole('button', { name: 'Copy here' }).click()
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible()

  await other.getByRole('button', { name: 'Add folder' }).first().click()
  await other.getByRole('button', { name: 'sub', exact: true }).click()
  await expect(other.getByRole('button', { name: 'big.bin', exact: true })).toBeVisible()
  const remove = other.getByRole('button', { name: 'Remove incomplete files' })
  await expect(remove).toHaveCount(0)

  // As when the browser stops halfway. It can take a moment before the other tab is really gone.
  await page.close()
  await expect(async () => {
    await other.getByRole('button', { name: 'Refresh' }).click()
    await expect(remove).toBeVisible({ timeout: 500 })
  }).toPass()
  await remove.click()
  await other.getByRole('alertdialog').getByRole('button', { name: 'Remove incomplete files' }).click()
  await expect(other.getByText('The incomplete files are removed.')).toBeVisible()
  await expect(remove).toHaveCount(0)
  await expect(other.getByRole('button', { name: 'empty.txt', exact: true })).toBeVisible()
  expect(await readFolder(other, 'sub')).toEqual([''])
})

test('renaming, deleting and undo keep the date of a file', async ({ page }) => {
  await openDisk(page)
  await writeFiles(page, { 'a.txt': 'a', 'Photos/1.txt': 'one' })
  const dates = (folder: string, file: string) =>
    page.evaluate(
      async (names) => {
        const root = await navigator.storage.getDirectory()
        const photos = await root.getDirectoryHandle(names[0]!)
        const handles = [await root.getFileHandle(names[1]!), await photos.getFileHandle('1.txt')]
        return Promise.all(handles.map(async (handle) => (await handle.getFile()).lastModified))
      },
      [folder, file],
    )
  const before = await dates('Photos', 'a.txt')
  await page.waitForTimeout(1100)

  await page.getByRole('button', { name: 'Add folder' }).first().click()
  for (const [name, newName] of [['a.txt', 'b.txt'], ['Photos', 'photos']] as const) {
    await page.getByRole('checkbox', { name: `Select ${name}` }).check()
    await page.getByRole('button', { name: 'Rename' }).first().click()
    await page.getByRole('textbox', { name: 'New name' }).fill(newName)
    await page.getByRole('dialog').getByRole('button', { name: 'Rename' }).click()
    await expect(page.getByRole('button', { name: newName, exact: true })).toBeVisible()
  }
  expect(await dates('photos', 'b.txt')).toEqual(before)

  await page.getByRole('checkbox', { name: 'Select all' }).check()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByText('Restored 2 items.')).toBeVisible()
  expect(await dates('photos', 'b.txt')).toEqual(before)
  expect(await readFolder(page, 'photos')).toEqual(['one'])
})
