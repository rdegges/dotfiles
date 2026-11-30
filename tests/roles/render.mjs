import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const source = new URL('../../', import.meta.url).pathname

export function render(file, data = {}, destination) {
  const home = destination ?? mkdtempSync(join(tmpdir(), 'role-render-'))
  try {
    return execFileSync('chezmoi', ['--source', source, '--destination', home, '--override-data',
      JSON.stringify({ work: false, chezmoi: { os: 'darwin' }, ...data }),
      'execute-template', '--file', join(source, file)], { encoding: 'utf8', env: { HOME: home, PATH: process.env.PATH } })
  } finally {
    if (!destination) rmSync(home, { recursive: true, force: true })
  }
}
