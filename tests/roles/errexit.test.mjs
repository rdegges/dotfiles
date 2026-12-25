import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { render, source } from './render.mjs'
import { testShells } from './shells.mjs'

// Use shell syntax to distinguish a condition from an assertion in its body.
// In particular, && and || *inside* [[ ... ]] do not handle its status.
// macOS /bin/bash 3.2.57 also ignores a failed (( ... )) under set -e, and a
// failed [[ ]] or (( )) that ends an && or || list (observed on macOS 27.2.1:
// `set -e; true && [[ 1 == 2 ]]; echo CONT` prints CONT). Only the operands
// before the last one are handled, unless the whole list is.
function bareTests(script, file, offset = 0) {
  if (!script.includes('[[') && !script.includes('((')) return []
  const tree = JSON.parse(execFileSync('shfmt', ['-ln', 'bash', '--to-json', '--filename', file], { input: script }))
  const handled = new Set()
  const violations = []
  const bytes = Buffer.from(script)
  function walk(node) {
    if (!node || typeof node !== 'object') return
    if (node.Type === 'FuncDecl') handled.add(node.Body.Cmd.Stmts?.at(-1))
    if (Array.isArray(node.Cond)) handled.add(node.Cond.at(-1))
    if (node.Cmd?.Type === 'BinaryCmd') {
      const pos = node.Cmd.OpPos.Offset
      if (['&&', '||'].includes(bytes.toString('utf8', pos, pos + 2))) {
        handled.add(node.Cmd.X)
        if (handled.has(node)) handled.add(node.Cmd.Y)
      }
    }
    if (['TestClause', 'ArithmCmd'].includes(node.Cmd?.Type) && !handled.has(node)) {
      violations.push(file + ':' + (offset + node.Cmd.Pos.Line))
    }
    if (node.Hdoc) {
      const { Pos, End } = node.Hdoc
      const body = bytes.toString('utf8', Pos.Offset, End.Offset)
      const script = body.slice(0, body.lastIndexOf('\n') + 1)
      if (errexit.test(script)) violations.push(...bareTests(script, file, offset + Pos.Line - 1))
    }
    for (const child of Object.values(node)) walk(child)
  }
  walk(tree)
  return violations
}

function scripts(text, file) {
  if (!file.endsWith('.md')) return [{ body: text, offset: 0 }]
  return [...text.matchAll(/^([ \t]*)(`{3,}|~{3,})(?:bash|sh|shell)[ \t]*\n([\s\S]*?)^\1\2[ \t]*$/gm)].map(m => ({
    body: m[3].split('\n').map(line => line.startsWith(m[1]) ? line.slice(m[1].length) : line).join('\n'),
    offset: text.slice(0, m.index).split('\n').length,
  }))
}

const errexit = /\bset[ \t]+(?:[^;\n#]*?[ \t]+)?(?:-[a-zA-Z]*e[a-zA-Z]*\b|-o[ \t]+errexit\b)/

test('bare [[ ]] is rejected with its source line, including inside a conditional body', () => {
  const input = 'set -eu\nf() {\n [[ a ]]\n}\nif [[ a ]]; then\n [[ a && b ]] # unhandled\nfi\n[[ a ]] || exit 1\n{\n [[ a ||\n b ]]\n}\n'
  assert.deepEqual(bareTests(input, 'fixture'), ['fixture:6', 'fixture:10'])
  assert.deepEqual(bareTests('until [[ a ]]; do true; done\nwhile [[ a ]]; do true; done\n[[ a ]] && true', 'fixture'), [])
  assert.deepEqual(bareTests("bash <<'END'\nset -eu\n[[ x ]]\nEND\n", 'fixture'), ['fixture:3'])
})

// Each flagged line below is a silent no-op under macOS /bin/bash 3.2.57 with set -e.
test('bare (( )) and a [[ ]] or (( )) that ends an && or || list are rejected', () => {
  const input = 'set -e\n(( n ))\ntrue && [[ a ]]\nfalse || [[ a ]]\nx && y && (( n ))\n'
  assert.deepEqual(bareTests(input, 'fixture'), ['fixture:2', 'fixture:3', 'fixture:4', 'fixture:5'])
  const handledInput = 'set -e\n(( n )) || exit 1\nif a && [[ b ]]; then :; fi\nwhile x || (( n )); do :; done\n' +
    'f() {\n a && [[ b ]]\n}\n[[ a ]] && [[ b ]] || exit 1\n[[ a ]] && true\n'
  assert.deepEqual(bareTests(handledInput, 'fixture'), [])
})

test('set -e scripts and Markdown bash blocks handle every [[ ]] assertion', () => {
  const files = execFileSync('git', ['-C', source, 'ls-files', '--cached', '--others', '--exclude-standard', '-z'], { encoding: 'utf8' })
    .split('\0').filter(file => file && !file.startsWith('tests/'))
  const isDoc = file => file === 'README.md' || file.startsWith('docs/')
  const checked = new Set()
  const violations = []
  for (const file of files) {
    const path = join(source, file)
    if (!lstatSync(path).isFile()) continue
    const text = readFileSync(path, 'utf8')
    for (const { body, offset } of scripts(text, file)) {
      if (!isDoc(file) && !errexit.test(body)) continue
      checked.add(file)
      // Keep line numbers and the shell text of all branches in the template.
      const script = body.replace(/{{[\s\S]*?}}/g, action => action.replace(/[^\n]/g, ''))
      violations.push(...bareTests(script, file, offset))
    }
  }
  for (const file of ['docs/remote-control.md', 'run_before_00-session-policy.sh.tmpl']) assert.ok(checked.has(file), file)
  assert.deepEqual(violations, [], 'bare [[ ]] under errexit: ' + violations.join(', '))
})

// Includes and inline template branches can change the shell program on disk.
testShells('rendered Darwin hooks parse and handle [[ ]] under errexit', (t, bash) => {
  const hooks = readdirSync(source).filter(file => file.startsWith('run_') && file.endsWith('.sh.tmpl'))
  assert.ok(hooks.includes('run_before_00-session-policy.sh.tmpl'))
  for (const data of [{}, { work: true }, { homelab: true }, { role: 'agent' }, { role: 'invalid' }]) {
    for (const file of hooks) {
      const script = render(file, data)
      if (!script) continue
      const location = file + ' (rendered ' + JSON.stringify(data) + ')'
      execFileSync(bash, ['-n'], { input: script })
      if (errexit.test(script)) assert.deepEqual(bareTests(script, location), [], location)
    }
  }
})
