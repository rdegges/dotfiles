import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

// Bash chooses POSIX mode from argv[0]. Use the name from the production shebang.
export function testShells(name, fn, interpreter = 'bash') {
  test('linux ' + interpreter + ': ' + name, t => fn(t, interpreter))
  const build = process.env.CRC_MACOS_SH
  test('macos ' + interpreter + ': ' + name, {
    skip: !build && 'CRC_MACOS_SH is unset (run tests/run-in-docker.sh)',
  }, t => {
    const bin = mkdtempSync(join(tmpdir(), 'target-shell-'))
    t.after(() => rmSync(bin, { recursive: true, force: true }))
    const shell = join(bin, interpreter)
    symlinkSync(realpathSync(build), shell)
    const mode = interpreter === 'sh' ? 'shopt -oq posix' : '! shopt -oq posix'
    const version = execFileSync(shell, ['-c', mode + ' && echo "$BASH_VERSION"'], { encoding: 'utf8' })
    assert.match(version, /^3\.2\.57\(/)
    return fn(t, shell)
  })
}
