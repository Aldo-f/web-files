import { appendFileSync } from 'node:fs'

const lines = []
let failures = 0

/** Shows every check, also after one that fails. */
export function check(name, isGood, detail = '') {
  if (!isGood) failures++
  const line = `${isGood ? '✅' : '❌'} ${name}${detail ? `: ${detail}` : ''}`
  console.log(line)
  lines.push(line)
}

export const note = (text) => {
  console.log(text)
  lines.push(text)
}

/** The page of the run on GitHub shows the same lines. */
export function finish(title) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## ${title}\n\n${lines.join('\n\n')}\n`)
  process.exitCode = failures ? 1 : 0
}

/** Tries again until it gives something, or the time is over. */
export async function until(action, timeout = 10_000) {
  const end = Date.now() + timeout
  for (;;) {
    const found = await action()
    if (found || Date.now() > end) return found
    await new Promise((done) => setTimeout(done, 100))
  }
}
