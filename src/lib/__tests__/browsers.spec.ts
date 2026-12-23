// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import config from '../../../vite.config'

it('builds for the browser versions that the README names', () => {
  const [chrome, firefox, safari] = /^\| The site \| (\S+) \| (\S+) \| (\S+) \|/m.exec(readFileSync('README.md', 'utf8'))!.slice(1)
  expect(config.build?.target).toEqual([`chrome${chrome}`, `edge${chrome}`, `firefox${firefox}`, `safari${safari}`])
})
