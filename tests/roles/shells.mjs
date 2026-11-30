import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'

export function macosShell(interpreter) {
  const bash = process.env.CRC_MACOS_SH
  const probe = (shell, script) => execFileSync(shell, ['-c', script], { encoding: 'utf8' })
  assert.match(probe(bash, 'echo "$MACHTYPE"'), /apple-darwin/, 'CRC_MACOS_SH must be an Apple shell')
  assert.equal(process.platform, 'darwin')
  assert.equal(bash, '/bin/bash')
  const shell = interpreter === 'sh' ? '/bin/sh' : bash
  const mode = interpreter === 'sh' ? 'shopt -oq posix' : '! shopt -oq posix'
  assert.match(probe(shell, mode + ' && echo "$BASH_VERSION $MACHTYPE"'), /^3\.2\.57\(.*apple-darwin/)
  return shell
}

export const macosSkip = process.env.CRC_MACOS_SH === undefined && 'CRC_MACOS_SH is unset'

export function testShells(name, fn, interpreter = 'bash') {
  test('linux ' + interpreter + ': ' + name, t => fn(t, interpreter))
  test('macos ' + interpreter + ': ' + name, { skip: macosSkip }, t => fn(t, macosShell(interpreter)))
}
