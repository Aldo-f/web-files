import { watch } from 'vue'
import { t } from '@/i18n'
import {
  type Backup,
  backupChoice,
  type BackupProblem,
  Backups,
  chooseBackup,
  clearBackups,
  entryOf,
  MAX_DAYS,
  supportsBackup,
  type Unsaved,
} from '@/lib/backup'
import { filesIn, isEdited, type TrackedFile } from '@/lib/edits'
import { holdFile } from '@/lib/hold'
import { formatDate, splitName } from '@/lib/names'
import { explainError, type Failure } from '@/lib/operations'
import { clearStorage } from '@/lib/storage'
import type { ZipArchive } from '@/lib/zip'
import { useDialogs } from './useDialogs'
import { useFiles } from './useFiles'

const MAX_ZIP_SIZE = 200 * 1024 * 1024
const SHOWN_NAMES = 20
const PERMISSIONS_HELP = 'https://github.com/KobeBrandt/web-files#backups-and-clear-everything'

const { ask } = useDialogs()
const { undownloaded, changedZips, opened, editorChanged, notice, supportsDisk, bringBack, closeAll } = useFiles()

const backups = new Backups()

let last: Promise<unknown> = Promise.resolve()
/** One at a time, so a file is never written and removed at the same moment. */
function inTurn<T>(action: () => Promise<T>): Promise<T> {
  const turn = last.then(action)
  last = turn.catch(() => {})
  return turn
}

const editedFiles = () => [...undownloaded.value.values()].flat().map(({ file }) => file).filter(isEdited)

async function unsavedZip(zip: ZipArchive): Promise<Unsaved> {
  const found = await filesIn(await zip.root.list())
  const size = found.reduce((total, { file }) => total + (file.size ?? 0), 0)
  const name = zip.isZip ? zip.name : `${splitName(zip.name).base}.zip`
  // With the password of the zip itself, so what is in it stays closed here too.
  const read = async () => (await zip.toFile(name)).read()
  return {
    key: zip,
    name,
    version: found.flatMap(({ file, path }) => [[...path, file.name].join('/'), file.read]),
    read: size > MAX_ZIP_SIZE ? null : read,
  }
}

async function findUnsaved(): Promise<Unsaved[]> {
  // Copies share the mark and the contents, so one of them is enough.
  const files = new Map(editedFiles().map((file) => [file.edited!, file]))
  const zips = await Promise.all([...changedZips.value].map(unsavedZip))
  return [...[...files].map(([key, file]) => ({ key, name: file.name, version: [file.name], read: () => file.read() })), ...zips]
}

async function askChoice() {
  const answer = await ask({
    title: t.value.backupTitle,
    body: t.value.backupBody(MAX_DAYS),
    confirm: t.value.backupYes,
    cancel: t.value.backupNo,
  })
  chooseBackup(answer === null ? 'no' : 'yes')
}

/** Next to what the app was telling, because that can have the Undo button. */
function tell(problems: BackupProblem[]) {
  const texts = { full: t.value.backupFull, large: t.value.backupLarge, failed: t.value.backupFailed }
  const text = problems.map(({ name, reason }) => texts[reason](name)).join(' ')
  const before = notice.value ?? { kind: 'problem' as const, text: '' }
  if (text) notice.value = { ...before, text: `${before.text} ${text}`.trim() }
}

async function keep() {
  if (backupChoice() === 'no') return
  const unsaved = await findUnsaved()
  if (unsaved.length && backupChoice() === null) await askChoice()
  tell(await backups.keep(unsaved))
}

async function offer(left: Backup[]) {
  const answer = await ask({
    title: t.value.bringBackTitle(left.length),
    body: t.value.bringBackBody(MAX_DAYS),
    list: left.slice(0, SHOWN_NAMES).map(({ name, time }) => ({ name, text: formatDate(new Date(time)) })),
    more: left.length - SHOWN_NAMES,
    confirm: t.value.bringBack,
    cancel: t.value.notNow,
    alternative: { label: t.value.delete, value: 'delete', danger: true },
  })
  if (answer === 'delete') await inTurn(() => backups.forget(left))
  else if (answer !== null) await inTurn(() => putBack(left))
}

async function putBack(left: Backup[]) {
  const ready: { backup: Backup; entry: TrackedFile }[] = []
  const failures: Failure[] = []
  for (const backup of left) {
    try {
      // The backup goes away after downloading, and the file has to work after that.
      ready.push({ backup, entry: entryOf(backup, await holdFile(backup.file)) })
    } catch (error) {
      failures.push({ name: backup.name, reason: explainError(error) })
    }
  }
  await bringBack(ready.map(({ entry }) => entry))
  // Someone can keep typing in another file instead. The rest is offered again later.
  const marks = new Set(editedFiles().map(({ edited }) => edited))
  for (const { backup, entry } of ready) {
    if (marks.has(entry.edited)) backups.adopt(entry.edited!, backup, [entry.name])
  }
  if (failures.length) notice.value = { kind: 'problem', text: t.value.someFailed, failures }
}

async function start() {
  if (!(await supportsBackup())) return
  watch([undownloaded, changedZips], () => inTurn(keep).catch(() => {}))
  const offerAndTell = (left: Backup[]) =>
    offer(left).catch((error: unknown) => {
      notice.value = { kind: 'problem', text: `${t.value.someFailed} ${explainError(error)}` }
    })
  // Without a question there is nothing to tell when the browser breaks its own storage.
  await backups.findLeft(offerAndTell).catch(() => {})
}

const forgetAll = () => inTurn(() => backups.forgetAll()).catch(() => {})

async function clearEverything() {
  const names = [...editedFiles(), ...changedZips.value, ...(editorChanged.value && opened.value ? [opened.value] : [])]
    .map(({ name }) => name)
  const lost = [...new Set(names)]
  const answer = await ask({
    title: t.value.clearTitle,
    body: lost.length ? t.value.clearBodyUnsaved : t.value.clearBody,
    list: lost.slice(0, SHOWN_NAMES).map((name) => ({ name, text: '' })),
    more: lost.length - SHOWN_NAMES,
    confirm: t.value.clearEverything,
    danger: true,
  })
  if (answer === null) return
  try {
    await closeAll()
    await inTurn(() => clearBackups(clearStorage))
    const help = { label: t.value.browserPermissions, run: () => void window.open(PERMISSIONS_HELP, '_blank', 'noopener') }
    notice.value = { kind: 'done', text: t.value.cleared, action: supportsDisk ? help : undefined }
  } catch (error) {
    notice.value = { kind: 'problem', text: t.value.cantClear(explainError(error)) }
  }
}

export const useBackup = () => ({ start, forgetAll, clearEverything })
