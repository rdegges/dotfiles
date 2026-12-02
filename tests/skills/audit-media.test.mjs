// Structural and safety invariants for the audit-media skill.
//
// Run from the repo root (ffmpeg and mkvtoolnix are optional; without them the
// mkvpropedit selector and track-tag tests skip):
//   docker run --rm -v "$PWD":/w -w /w node:latest sh -c \
//     'apt-get update -qq && apt-get install -y -qq ffmpeg mkvtoolnix >/dev/null && node --test tests/skills/'
//
// What a pass proves: the skill hardcodes the user's stack (Jellyfin as the
// server and a primary player, Infuse as a primary player, Seerr for requests, qBittorrent and
// SABnzbd as the download clients, Sonarr, Radarr, Prowlarr, Bazarr as the *arr apps, and
// Gluetun, the queue cleaner, and the remux-on-import tool as helpers), with
// one row per app and no other server, player, request, or download app named;
// it holds no IP, tailnet domain, URL, LAN host name, host:port, or API-key
// shape (this repo is public), and, only when PRIVATE_HOSTS_FILE is set, none
// of the host names listed in that file; it sends the agent to memory or the
// user for them; it stays read-only before Step 5 except for one early write
// (a `docker stop` of the leaking Gluetun dependent, qBittorrent or SABnzbd, with its marker), and in Steps 1-4 it reads SABnzbd only through allow-listed read
// calls, with the config read limited to two misc keys. The skill acts with no
// question only under the act rule (evidence, one answer, recoverable), the
// resume-point rule, and the standing-answer rules; it can delete only through
// the closed list of tagged deletes, and every Step 5 bullet that deletes or
// removes names its tag; credentials, policy and taste, removing or
// unmonitoring an item, monitoring, restarts, host-level changes, and a
// library video that is the only copy sit behind "Hard limits", each with the
// evidence and thresholds that the text states; the client-fault rule blocks
// removals while a client fault holds; the track policy keeps one default
// audio, at most one default subtitle, and no forced foreign subtitle, and
// settles uncertain tracks only by the stated thresholds; Step 6 re-checks
// every fix before "done". The stack health checks each have three outcomes
// (pass, fault, cannot evaluate, never counted as a pass); the VPN ladder,
// the port or preset probe, seed removal, usenet-first write-back, the
// starvation restart, and the webhook restore each state their order, their
// conditions, and their rollback; every restart and start is on one closed
// list, and every recreate pulls no image. With ffmpeg and mkvtoolnix installed, it also proves the
// skill's selector rule (mkvpropedit track:N = ffprobe stream index + 1) on a
// real MKV with a font attachment, and the track-tag pitfall on a real MKV: a
// per-track LANGUAGE=und tag overrides the header language in ffprobe, and
// mkvpropedit --tags track:N: removes it and keeps the global tags; on an
// mkvmerge-muxed file, --set language alone does not fix it, and the removal
// touches only that track (its statistics tags go with it). No step anywhere
// calls a SABnzbd write mode. A pass proves only that the text states these
// rules. It says nothing about the live Jellyfin, Seerr, SABnzbd, Prowlarr,
// Bazarr, Gluetun, qBittorrent, or *arr APIs (field names, endpoints, defaults), or whether an agent
// obeys the text; that needs a supervised run against the real library.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const skill = readFileSync(new URL('../../dot_claude/skills/audit-media/SKILL.md', import.meta.url), 'utf8')

function frontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n/)
  assert.ok(m, 'no --- frontmatter block at top of file')
  const out = {}
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([a-z-]+):\s*(.*)$/)
    if (kv) out[kv[1]] = kv[2].replace(/^"(.*)"$/, '$1')
  }
  return out
}

function section(prefix) {
  const re = new RegExp(`^## ${prefix}[^\\n]*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm')
  const m = skill.match(re)
  assert.ok(m, `no "## ${prefix}..." section`)
  return m[1]
}

function subsection(body, title) {
  const m = body.match(new RegExp(`^### ${title}\\s*\\n([\\s\\S]*?)(?=^### |(?![\\s\\S]))`, 'm'))
  assert.ok(m, `no "### ${title}" subsection`)
  return m[1]
}

// Rows of the "## The stack" table, keyed by app name.
function stackRows() {
  const rows = {}
  for (const line of section('The stack').split('\n')) {
    const cells = line.split('|').slice(1, -1).map((c) => c.trim())
    if (cells.length !== 3 || cells[0] === 'App' || /^-+$/.test(cells[0])) continue
    assert.ok(!(cells[0] in rows), `${cells[0]} has two rows in the stack table`)
    rows[cells[0]] = { job: cells[1], use: cells[2] }
  }
  return rows
}

// Top-level "- " bullets of a list, with their wrapped and indented lines joined.
function bullets(body) {
  return body.split(/^- /m).slice(1).map((b) => b.replace(/\s+/g, ' ').trim())
}

// --- The hardcoded stack (the user's explicit requirement) ------------------

const STACK = {
  Jellyfin: /media server/i,
  Infuse: /primary player/i,
  Seerr: /request/i,
  Sonarr: /tv|series|episode/i,
  Radarr: /movie/i,
  Prowlarr: /indexer/i,
  Bazarr: /subtitle/i,
  qBittorrent: /download client/i,
  SABnzbd: /usenet download client/i,
  Gluetun: /vpn/i,
  Cleanuparr: /clean|queue/i,
  Muxarr: /remux/i,
}

test('stack table: exactly the user\'s apps, one row each, each with its role', () => {
  const rows = stackRows()
  assert.deepEqual(Object.keys(rows).sort(), Object.keys(STACK).sort())
  for (const [app, role] of Object.entries(STACK)) {
    assert.match(rows[app].job, role, `${app} row does not state its role: "${rows[app].job}"`)
  }
})

test('Jellyfin and Infuse are the primary players; Jellyfin is also the server', () => {
  const rows = stackRows()
  const primary = Object.keys(rows).filter((a) => /primary player/i.test(rows[a].job))
  assert.deepEqual(primary.sort(), ['Infuse', 'Jellyfin'])
  assert.match(rows.Jellyfin.job, /server/i)
})

test('no app outside the stack is named (the skill is not generic)', () => {
  const others = /\b(Plex|Emby|Kodi|VLC|Overseerr|Jellyseerr|Ombi|Transmission|Deluge|rTorrent|NZBGet|Lidarr|Readarr|Whisparr|Jackett)\b/gi
  assert.deepEqual(skill.match(others) ?? [], [])
})

test('description names every stack app the skill acts on, and the arg forms', () => {
  const d = frontmatter(skill).description
  for (const app of ['Jellyfin', 'Infuse', 'Seerr', 'Sonarr', 'Radarr', 'qBittorrent', 'SABnzbd', 'Bazarr', 'Gluetun']) {
    assert.ok(d.includes(app), `description does not name ${app}`)
  }
  assert.match(d, /\/audit-media/)
  assert.match(d, /'all'/)
  const scope = section('Scope')
  assert.match(scope, /^- No argument:/m)
  assert.match(scope, /^- `all`:/m)
  assert.match(scope, /^- A title or path:/m)
})

test('description fits the 1024-character skill description limit', () => {
  assert.ok(frontmatter(skill).description.length <= 1024)
})

// --- No machine facts in a public repo --------------------------------------

test('no host, IP, tailnet name, URL, or API key is in the skill', () => {
  const leaks = [
    /\b\d{1,3}(\.\d{1,3}){3}\b/, // IPv4
    /\.ts\.net\b/i, // tailnet
    /https?:\/\//i, // any URL
    /\b[a-z0-9-]+\.(local|lan|home|internal)\b/i, // LAN host names
    /:\d{4,5}\b/, // host:port
    /\b[a-f0-9]{32}\b/i, // *arr / Jellyfin API key shape
  ]
  for (const re of leaks) assert.doesNotMatch(skill, re)
})

// Generic patterns cannot catch a bare host name, and listing it here would
// publish it. This test reads host and tailnet names from a file outside the
// repo, one per line ('#' starts a comment), and skips when no file is given.
// List only host names: this skill names its apps on purpose.
//   docker run --rm -v "$PWD":/w -w /w -v /path/to/hosts.txt:/hosts.txt:ro \
//     -e PRIVATE_HOSTS_FILE=/hosts.txt node:latest node --test tests/skills/
const hostsFile = process.env.PRIVATE_HOSTS_FILE

// Keep the 1-based file line with each name, so a hit points at the right line
// even when comments or blank lines come before it.
function parseHostNames(text) {
  return text.split('\n')
    .map((l, i) => ({ line: i + 1, name: l.replace(/#.*/, '').trim() }))
    .filter((e) => e.name)
}

// Case-insensitive substring match, so a name inside a longer token
// (name-nas, name.lan) still counts. A hit holds the source and line, never the name.
function hostNameHits(entries, sources) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const hits = []
  for (const [where, text] of sources) {
    for (const { line, name } of entries) {
      if (new RegExp(esc(name), 'i').test(text)) hits.push(`${where}: hosts file line ${line}`)
    }
  }
  return hits
}

test('positive control: the host-name check fires on a planted name, case-insensitive, inside a token', () => {
  const entries = parseHostNames('examplehost-zz9\n')
  assert.deepEqual(hostNameHits(entries, [['doc', 'ssh to EXAMPLEHOST-ZZ9-nas.lan now']]), ['doc: hosts file line 1'])
  assert.deepEqual(hostNameHits(entries, [['doc', 'no such name here']]), [])
})

test('host-name check: comments, blank lines, CRLF, and inline comments are skipped, and hits name the real file line', () => {
  const entries = parseHostNames('# header\r\n\r\n   \r\nexamplehost-zz9 # the box\r\n  # indented comment\r\nother-zz8\r\n')
  assert.deepEqual(entries, [{ line: 4, name: 'examplehost-zz9' }, { line: 6, name: 'other-zz8' }])
  assert.deepEqual(hostNameHits(entries, [['a', 'other-zz8'], ['b', 'examplehost-zz9']]),
    ['a: hosts file line 6', 'b: hosts file line 4'])
  assert.deepEqual(parseHostNames('# only a comment\n\n'), [])
})

test('host-name check: regex metacharacters in a name match only literally', () => {
  const entries = parseHostNames('box.zz9\nnas(1)\n')
  assert.deepEqual(hostNameHits(entries, [['doc', 'boxXzz9 and nas1']]), [])
  assert.deepEqual(hostNameHits(entries, [['doc', 'box.zz9 and nas(1)']]), ['doc: hosts file line 1', 'doc: hosts file line 2'])
})

test('host-name check: a hit never carries the name it found', () => {
  const hits = hostNameHits(parseHostNames('examplehost-zz9\n'), [['doc', 'examplehost-zz9']])
  assert.equal(hits.length, 1)
  for (const h of hits) assert.doesNotMatch(h, /examplehost/i)
})

test('no private host name from PRIVATE_HOSTS_FILE is in the skill or this test file',
  { skip: hostsFile ? false : 'PRIVATE_HOSTS_FILE not set (see the comment above this test)' }, () => {
    assert.ok(existsSync(hostsFile), `PRIVATE_HOSTS_FILE ${hostsFile} does not exist`)
    const entries = parseHostNames(readFileSync(hostsFile, 'utf8'))
    // Fail closed: an empty list proves nothing.
    assert.ok(entries.length > 0, 'PRIVATE_HOSTS_FILE holds no names')
    const self = readFileSync(new URL(import.meta.url), 'utf8')
    // Report the line number in the hosts file, not the name, so logs stay clean.
    assert.deepEqual(hostNameHits(entries, [['SKILL.md', skill], ['test file', self]]), [])
  })

test('Step 1 gets the setup from memory or one question, never a guess', () => {
  assert.match(section('The stack'), /host, the paths, the URLs, and the API keys are not in this skill/)
  const s1 = section('Step 1')
  assert.match(s1, /Read the memory and project notes/)
  assert.match(s1, /ask the user one question/)
  assert.match(s1, /Do not guess a host, a credential, or a path/)
})

// --- Read-only before Step 5; the fix sections of Step 5 ----------------------

const EARLY_WRITE = '**The one early write.**'
const earlySteps = () => ['Step 1', 'Step 2', 'Step 3', 'Step 4'].map(section).join('\n')
const earlyWrite = () => {
  const paras = earlySteps().split(/\n\s*\n/).filter((p) => p.includes(EARLY_WRITE))
  assert.equal(paras.length, 1, `Steps 1-4 hold ${paras.length} "${EARLY_WRITE}" paragraphs, not 1`)
  return paras[0]
}

// Updated with the second Gluetun dependent: the early write stops whichever dependent leaks.
test('Steps 1-4 are read-only except the one early write, which only stops a Gluetun dependent', () => {
  assert.match(section('Step 1'), /Use read-only commands until Step 5\. The one early write below is the only exception\./)
  const mutating = /mkvpropedit|mkvmerge|removeFromClient|blocklist=|\b(rm|mv)\s|-X\s*(POST|PUT|DELETE|PATCH)|\bDELETE\b|pkill|docker (restart|stop|rm|start|up|compose|kill)|setPreferences/g
  const ew = earlyWrite()
  assert.deepEqual(ew.match(mutating), ['docker stop'])
  assert.match(ew, /If the route of a dependent is a Leak while it runs, apply the standing stop rule/)
  const leakDef = flat(section('Step 1')).match(/\*\*Leak:\*\*[^*]*/)
  assert.ok(leakDef, 'Step 1 does not define Leak')
  for (const f of ['`NetworkMode`', 'the family result is equal']) assert.ok(leakDef[0].includes(f), `the Leak definition does not name ${f}`)
  assert.match(flat(section('Step 1')), /\*\*equal:\*\* the exit IP equals `wan_ip`/)
  const rest = earlySteps().split(/\n\s*\n/).filter((p) => !p.includes(EARLY_WRITE)).join('\n\n')
  assert.deepEqual(rest.match(mutating) ?? [], [])
})

const queueFixes = () => subsection(section('Step 5'), 'Queue fixes')
const libraryFixes = () => bullets(subsection(section('Step 5'), 'Library fixes'))
const libraryFix = (title) => {
  const b = libraryFixes().find((x) => x.startsWith(`**${title}`))
  assert.ok(b, `no "${title}" bullet in Library fixes`)
  return b
}
const queueFix = (title) => {
  const b = bullets(queueFixes()).find((x) => x.startsWith(`**${title}`))
  assert.ok(b, `no "${title}" bullet in Queue fixes`)
  return b
}
const hardLimits = () => subsection(section('When to act and when to ask'), 'Hard limits')
const hardLimit = (title) => {
  const b = bullets(hardLimits()).find((x) => x.startsWith(`**${title}`))
  assert.ok(b, `no "${title}" bullet in Hard limits`)
  return b
}

test('language tags are set only when the language is certain; otherwise "Left as is"', () => {
  const tags = libraryFix('Missing language tags')
  assert.match(tags, /only when the language is certain/)
  assert.match(tags, /If you are not sure, leave the tag and report it under "Left as is"/)
})

test('fake removal goes through the Sonarr/Radarr queue, blocklists, and names the indexer', () => {
  const q = queueFixes().replace(/\s+/g, ' ')
  assert.match(q, /All removals go through the Sonarr or Radarr queue/)
  assert.match(q, /"Remove and block" means `blocklist=true`/)
  assert.match(q, /`removeFromClient=true` for usenet jobs, fakes/)
  assert.match(q, /Prowlarr indexer/)
  assert.match(queueFix('Wrong release, wrong language, fake.'), /Remove and block \(`queue-removal`\)/)
})

// --- Track policy and verification -------------------------------------------

test('track policy: one default audio, at most one default subtitle, no forced foreign subtitle', () => {
  const policy = subsection(section('Step 4'), 'The track policy')
  assert.match(policy, /Exactly one audio track and at most one subtitle track have the `default` flag/)
  assert.match(policy, /No foreign subtitle has the `forced` flag/)
  assert.match(policy, /recorded language preference, that preference wins/)
})

test('Step 6 re-probes changed files and gates "done" on its checks', () => {
  const s6 = section('Step 6')
  assert.match(s6, /Run `ffprobe` again on each file that you changed/)
  assert.match(s6, /Check every flag and tag that you wrote in Step 5/)
  assert.match(s6, /exactly one audio track has the `default` flag/i)
  assert.match(s6, /At most one subtitle track has the `default` flag/)
  assert.match(s6, /No foreign subtitle has the `forced` flag/)
  assert.match(s6, /Each language tag that you set is present/)
  assert.match(s6, /must be zero, or you must report each one/)
  assert.match(s6, /Wait for the job to finish/)
  assert.match(s6, /Do not report a fix as done until this step passes/)
})

test('ffprobe comes from the Jellyfin container, not a pulled image', () => {
  assert.match(section('Step 1'), /\/usr\/lib\/jellyfin-ffmpeg\/ffprobe/)
  assert.match(section('Step 1'), /Do not pull a Jellyfin image/)
})

// --- The selector rule, on a real MKV ----------------------------------------

const have = (bin) => spawnSync('sh', ['-c', `command -v ${bin}`]).status === 0
const tools = ['ffmpeg', 'ffprobe', 'mkvpropedit']
const skip = tools.every(have) ? false : `${tools.filter((t) => !have(t)).join(', ')} not installed (see the run command at the top)`

// Always runs, so the text the real-MKV test below checks cannot drift while it skips.
test('selector rule text: track:N is the ffprobe index + 1, and attachments are not audio', () => {
  assert.match(skill, /The selector `track:N` is the ffprobe stream index \+ 1/)
  assert.match(skill, /Font attachments are streams of type `attachment`/)
})

test('selector rule: mkvpropedit track:(ffprobe index + 1) edits that stream, with a font attachment present', { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-media-'))
  const file = join(dir, 'Title (2024).mkv')
  writeFileSync(join(dir, 's.srt'), '1\n00:00:00,000 --> 00:00:01,000\nhi\n')
  writeFileSync(join(dir, 'f.ttf'), 'font')
  const ff = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=d=1:s=64x64', '-f', 'lavfi', '-i', 'sine=d=1',
    '-f', 'lavfi', '-i', 'sine=d=1', '-i', join(dir, 's.srt'), '-i', join(dir, 's.srt'),
    '-map', '0', '-map', '1', '-map', '2', '-map', '3', '-map', '4', '-c:v', 'mpeg4', '-c:a', 'mp2', '-c:s', 'srt',
    '-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=jpn',
    '-metadata:s:s:0', 'language=eng', '-metadata:s:s:1', 'language=spa',
    '-disposition:a:0', 'default', '-disposition:a:1', '0', '-disposition:s:0', '0', '-disposition:s:1', 'default+forced',
    '-attach', join(dir, 'f.ttf'), '-metadata:s:t', 'mimetype=font/ttf', file], { encoding: 'utf8' })
  assert.equal(ff.status, 0, ff.stderr)
  const probe = () => JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file], { encoding: 'utf8' }).stdout)
    .streams.map((s) => ({ index: s.index, type: s.codec_type, lang: s.tags?.language, def: s.disposition.default, forced: s.disposition.forced }))
  const before = probe()
  assert.equal(before.at(-1).type, 'attachment', 'font attachment is not the last stream')
  const audio = (lang) => before.find((s) => s.type === 'audio' && s.lang === lang).index
  const sub = (lang) => before.find((s) => s.type === 'subtitle' && s.lang === lang).index
  // Anime policy: Japanese audio and English dialogue subtitle default; nothing forced.
  const ed = spawnSync('mkvpropedit', ['-q', file,
    '--edit', `track:${audio('eng') + 1}`, '--set', 'flag-default=0',
    '--edit', `track:${audio('jpn') + 1}`, '--set', 'flag-default=1',
    '--edit', `track:${sub('spa') + 1}`, '--set', 'flag-default=0', '--set', 'flag-forced=0',
    '--edit', `track:${sub('eng') + 1}`, '--set', 'flag-default=1',
    '--edit', `track:${audio('jpn') + 1}`, '--set', 'language=jpn'], { encoding: 'utf8' })
  assert.equal(ed.status, 0, ed.stderr + ed.stdout)
  const after = probe()
  const defaults = (type) => after.filter((s) => s.type === type && s.def === 1).map((s) => s.lang)
  assert.deepEqual(defaults('audio'), ['jpn'])
  assert.deepEqual(defaults('subtitle'), ['eng'])
  assert.deepEqual(after.filter((s) => s.forced === 1), [])
  assert.deepEqual(after.map((s) => s.type), before.map((s) => s.type), 'stream layout changed')
})

// --- The track-tag pitfall, on a real MKV --------------------------------------

// Always runs, so the pitfall text the real-file test below checks cannot drift while it skips.
test('track-tag pitfall text: confirm with mkvmerge -J, remove only that track\'s tags, never all tags', () => {
  const pitfalls = section('Known pitfalls')
  assert.ok(pitfalls.includes('`mkvmerge -J`'), 'pitfall does not name `mkvmerge -J`')
  assert.ok(pitfalls.includes('`LANGUAGE=und`'), 'pitfall does not name `LANGUAGE=und`')
  assert.ok(pitfalls.includes('`mkvpropedit --tags track:N:`'), 'pitfall does not name `mkvpropedit --tags track:N:`')
  assert.ok(pitfalls.includes('`--set language` alone does not fix it'), 'pitfall does not say `--set language` alone does not fix it')
  // `--tags all:` also deletes the global tags.
  assert.ok(!skill.includes('--tags all:'), 'the skill names `--tags all:`')
})

// Its own tool list: this test also needs mkvmerge, and the selector test above must not skip for it.
const tagTools = ['ffmpeg', 'ffprobe', 'mkvpropedit', 'mkvmerge']
const tagSkip = tagTools.every(have) ? false : `${tagTools.filter((t) => !have(t)).join(', ')} not installed (see the run command at the top)`

test('track-tag pitfall: a per-track LANGUAGE=und tag overrides the header in ffprobe; --tags track:N: removes it and keeps global tags', { skip: tagSkip }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-media-'))
  const file = join(dir, 'Title (2024).mkv')
  const ff = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=d=1:s=64x64', '-f', 'lavfi', '-i', 'sine=d=1',
    '-c:v', 'mpeg4', '-c:a', 'mp2', '-metadata:s:a:0', 'language=jpn', '-metadata', 'comment=keep-me', file], { encoding: 'utf8' })
  assert.equal(ff.status, 0, ff.stderr)
  const probe = () => JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { encoding: 'utf8' }).stdout)
  // Matroska tag names are upper case and ffprobe can report either case, so match keys without regard to case.
  const tagValues = (tags, key) => Object.entries(tags ?? {}).filter(([k]) => k.toLowerCase() === key).map(([, v]) => v)
  const audioLang = () => tagValues(probe().streams.find((s) => s.codec_type === 'audio').tags, 'language')
  const track = probe().streams.find((s) => s.codec_type === 'audio').index + 1
  const xml = join(dir, 'tags.xml')
  writeFileSync(xml, '<?xml version="1.0"?><Tags><Tag><Targets/><Simple><Name>LANGUAGE</Name><String>und</String></Simple></Tag></Tags>')
  const set = spawnSync('mkvpropedit', ['-q', file, '--tags', `track:${track}:${xml}`], { encoding: 'utf8' })
  assert.equal(set.status, 0, set.stderr + set.stdout)
  assert.deepEqual(audioLang(), ['und'], 'ffprobe does not report the per-track LANGUAGE tag over the header language')
  const mm = spawnSync('mkvmerge', ['-J', file], { encoding: 'utf8' })
  assert.equal(mm.status, 0, mm.stderr + mm.stdout)
  assert.equal(JSON.parse(mm.stdout).tracks.find((t) => t.type === 'audio').properties.language, 'jpn')
  const clear = spawnSync('mkvpropedit', ['-q', file, '--tags', `track:${track}:`], { encoding: 'utf8' })
  assert.equal(clear.status, 0, clear.stderr + clear.stdout)
  assert.deepEqual(audioLang(), ['jpn'])
  assert.deepEqual(tagValues(probe().format.tags, 'comment'), ['keep-me'], 'the global tags did not survive')
})

// The test above builds its file with ffmpeg and never runs `--set language`, so it
// cannot see two claims of the pitfall: that `--set language` alone does not fix the
// fault, and that the removal touches only that track. Real releases are muxed by
// mkvmerge, which writes per-track statistics tags (BPS, DURATION, ...); this test
// also pins what the removal does to them, and that mkvpropedit can write them back
// without the stale tag.
test('track-tag pitfall on an mkvmerge-muxed file: --set language alone fails, --tags track:N: clears only that track', { skip: tagSkip }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-media-'))
  const src = join(dir, 'src.mkv')
  const file = join(dir, 'Title (2024).mkv')
  const ff = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=d=1:s=64x64', '-f', 'lavfi', '-i', 'sine=d=1',
    '-f', 'lavfi', '-i', 'sine=d=1', '-map', '0', '-map', '1', '-map', '2', '-c:v', 'mpeg4', '-c:a', 'mp2',
    '-metadata:s:a:0', 'language=jpn', '-metadata:s:a:1', 'language=eng', src], { encoding: 'utf8' })
  assert.equal(ff.status, 0, ff.stderr)
  const mux = spawnSync('mkvmerge', ['-q', '-o', file, src], { encoding: 'utf8' })
  assert.equal(mux.status, 0, mux.stderr + mux.stdout)
  const streams = () => JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file], { encoding: 'utf8' }).stdout).streams
  const tag = (s, key) => Object.entries(s.tags ?? {}).filter(([k]) => k.toLowerCase() === key.toLowerCase()).map(([, v]) => v)
  const audio = () => streams().filter((s) => s.codec_type === 'audio')
  const [jpn, eng] = audio().map((s) => s.index + 1)
  assert.deepEqual(audio().map((s) => tag(s, 'language')), [['jpn'], ['eng']])
  assert.ok(audio().every((s) => tag(s, 'BPS').length === 1), 'mkvmerge wrote no statistics tags; the premise of this test is gone')
  const xml = join(dir, 'tags.xml')
  writeFileSync(xml, '<?xml version="1.0"?><Tags><Tag><Targets/><Simple><Name>LANGUAGE</Name><String>und</String></Simple></Tag></Tags>')
  const prop = (...args) => {
    const r = spawnSync('mkvpropedit', ['-q', file, ...args], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr + r.stdout)
  }
  prop('--tags', `track:${jpn}:${xml}`, '--tags', `track:${eng}:${xml}`)
  assert.deepEqual(audio().map((s) => tag(s, 'language')), [['und'], ['und']])
  // The pitfall: `--set language` alone does not fix it.
  prop('--edit', `track:${jpn}`, '--set', 'language=jpn')
  assert.deepEqual(tag(audio()[0], 'language'), ['und'], '`--set language` alone fixed the stale tag; the pitfall text is wrong')
  // The fix removes that track's tags only.
  prop('--tags', `track:${jpn}:`)
  assert.deepEqual(audio().map((s) => tag(s, 'language')), [['jpn'], ['und']], 'the removal touched the other audio track')
  assert.equal(tag(streams().find((s) => s.codec_type === 'video'), 'BPS').length, 1, 'the removal touched the video track tags')
  // Observed cost: the statistics tags of that track go too.
  assert.deepEqual(tag(audio()[0], 'BPS'), [], 'the removal kept the statistics tags (mkvtoolnix changed; revisit the pitfall)')
  // They can be written back, and the stale tag does not come back with them.
  prop('--add-track-statistics-tags')
  assert.equal(tag(audio()[0], 'BPS').length, 1)
  assert.deepEqual(tag(audio()[0], 'language'), ['jpn'])
})

test('the track-tag pitfall says the removal also drops that track\'s statistics tags, and how to write them back', () => {
  assert.match(section('Known pitfalls'), /--add-track-statistics-tags/)
})

// --- Fakes, guards, and Infuse -----------------------------------------------

test('a queue fake is a complete or import-blocked item; a library file is fake only under "The only copy"', () => {
  const fake = subsection(section('Step 4'), 'Queue and downloads').split('\n').find((l) => l.startsWith('| Fake |'))
  assert.ok(fake, 'no Fake row in "Queue and downloads"')
  assert.match(fake, /^\| Fake \| A Sonarr or Radarr queue item whose download is complete or import-blocked/)
  assert.match(fake, /library file under 50 MB, or an item that is still downloading, is a suspect only/)
  assert.match(fake, /A library file is fake only under "The only copy" in "Hard limits"/)
  const only = hardLimit('The only copy.')
  assert.match(only, /\(b\) `rule-b`: .*Do this only on a monitored item, and start a new search in the same run/)
})

test('Step 1 records how Infuse reaches the library, and Step 7 advice depends on it', () => {
  assert.match(section('Step 1'), /How Infuse reaches the library: SMB .* or a Jellyfin share/)
  assert.doesNotMatch(stackRows().Infuse.use, /directly over SMB/)
  const s7 = section('Step 7')
  assert.match(s7, /If Infuse reads the library over SMB/)
  assert.match(s7, /If Infuse uses a Jellyfin share, the fix is the Jellyfin match/)
})

test('seeding guard: no header edit on a hardlinked or still-seeding file; the file is deferred', () => {
  assert.match(section('Step 3'), /link count of each video/)
  const guard = libraryFix('Seeding guard.')
  assert.match(guard, /link count of the file is more than 1, or a qBittorrent torrent still holds the file, do not edit/)
  assert.match(guard, /Record the file as deferred/)
  assert.match(guard, /The next audit corrects the file/)
})

// --- Series layout and leftovers of deleted media ----------------------------

test('scope offers series and leftovers runs, and all includes both', () => {
  const scope = section('Scope')
  assert.match(scope, /^- `series`:/m)
  assert.match(scope, /^- `leftovers`:/m)
  assert.match(scope, /full `all` run includes the `series` and `leftovers` checks/)
  assert.match(frontmatter(skill).description, /'series', 'leftovers'/)
})

test('series layout: Sonarr is the source of truth and every known fault class is listed', () => {
  const body = subsection(section('Step 4'), 'Series layout')
  assert.match(body, /Sonarr is the source of truth/)
  for (const f of ['Folder name', 'Duplicate folders', 'Unmanaged folder', 'Missing folder', 'Loose files', 'Wrong library', 'Wrong match', 'No TMDB ID', 'Seerr link']) {
    assert.match(body, new RegExp(`^\\| ${f} \\|`, 'm'), `no "${f}" row`)
  }
})

test('leftovers: all six places are examined, and sizes are reported', () => {
  const body = subsection(section('Step 4'), 'Leftovers from deleted media')
  for (const p of ['Library folders', 'Sonarr and Radarr', 'Jellyfin', 'Seerr', 'qBittorrent', 'Download folders']) {
    assert.match(body, new RegExp(`^\\| ${p} \\|`, 'm'), `no "${p}" row`)
  }
  assert.match(body, /Give the size of each leftover/)
})

test('the Jellyfin series match uses only the exact ID from Sonarr, paired by path', () => {
  const match = libraryFix('Jellyfin series match from Sonarr.')
  assert.match(match, /exact TVDB or TMDB ID that Sonarr has/)
  assert.match(match, /Do this only when Sonarr gives the ID/)
  assert.match(match, /Pair the Jellyfin series with the Sonarr series by path, never by title/)
})

test('Step 6 checks series fixes against Sonarr and Seerr, and reports freed space', () => {
  const s6 = section('Step 6')
  assert.match(s6, /one series item with the Sonarr TVDB and TMDB IDs/)
  assert.match(s6, /disk space that the cleanup made free/)
})

test('Step 3 collects the series and leftover inputs: IDs, types, paths, video counts, and link counts', () => {
  const s3 = section('Step 3')
  assert.match(s3, /For the `series` and `leftovers` checks, also read/)
  assert.match(s3, /Every Sonarr series: path, title, year, TVDB ID, TMDB ID, series type/)
  assert.match(s3, /Every Radarr movie: path, TMDB ID, and whether it has a file/)
  assert.match(s3, /Every Jellyfin series and movie: path and provider IDs \(with a `userId`\)/)
  assert.match(s3, /top level of each library root, and the count of video files in each folder at any depth/)
  assert.match(s3, /`episodeFileDeleted` and `movieFileDeleted`/)
  assert.match(s3, /qBittorrent download folders, with sizes and link counts/)
})

test('the *arr leftovers row needs evidence of an earlier import; an item that never had a file is not a leftover', () => {
  const row = subsection(section('Step 4'), 'Leftovers from deleted media').split('\n').find((l) => l.startsWith('| Sonarr and Radarr |'))
  assert.match(row, /`episodeFileDeleted` or `movieFileDeleted`/)
  assert.match(row, /never had a file is a pending request, not a leftover/)
  assert.match(row, /Only report it/)
  assert.match(hardLimit('Remove or unmonitor a series or movie'), /Never offer to remove an item that never had a file/)
})

test('duplicate series folders: import the unique episodes first, shared ones go to the user, keep the Sonarr folder', () => {
  const b = libraryFix('Series folders.')
  assert.match(b, /keep the folder that Sonarr manages/)
  assert.match(b, /with Sonarr Manual Import, into episodes that have no file/)
  assert.match(b, /An episode that is a real video in both folders goes to "Needs your decision"/)
  assert.match(b, /Never delete a folder that still holds a video file/)
  assert.match(b, /Sonarr rename function for the episode files/)
})

test('removing a dead *arr item is a hard limit followed by a Seerr check; a Sonarr-ID match is followed by the Seerr scan', () => {
  assert.match(hardLimit('Remove or unmonitor a series or movie'), /After the user approves, make sure that Seerr no longer shows it as "available"/)
  assert.match(libraryFix('Jellyfin series match from Sonarr.'), /Then run the Seerr `jellyfin-full-scan` job/)
})

test('pitfall: a series folder renamed by hand must also change its path in Sonarr', () => {
  assert.match(section('Known pitfalls'), /renamed by hand keeps its old path in Sonarr.*Change the path in Sonarr, not only on disk/)
})

test('Step 6 checks are numbered 1..N with no gap or repeat (the series and leftover checks were inserted mid-list)', () => {
  const nums = section('Step 6').match(/^\d+(?=\. )/gm).map(Number)
  assert.deepEqual(nums, nums.map((_, i) => i + 1))
  assert.match(section('Step 6'), /^8\. After the Bazarr search is complete/m)
})

// The empty-folder delete is guarded: a series folder keeps its videos in season
// folders, and a pending Sonarr or Radarr item can point at a folder.
test('the `empty-folder` delete counts at any depth and skips folders an *arr item points at', () => {
  const b = libraryFix('Leftovers.')
  assert.match(b, /\(`empty-folder`\)/)
  assert.match(b, /at any depth/)
  assert.match(b, /no Sonarr or Radarr item has that path/)
})

test('qBittorrent leftovers need an import record and a missing library file, not only a link count', () => {
  const row = subsection(section('Step 4'), 'Leftovers from deleted media').split('\n').find((l) => l.startsWith('| qBittorrent |'))
  assert.match(row, /import is in the Sonarr or Radarr history/)
  assert.match(row, /link count of 1 alone does not prove this/)
})

// --- qBittorrent client health before a dead-torrent verdict (98080f4) --------
//
// A stalled torrent on a client with no DHT peers or a broken tracker is a client
// fault, not a dead release. These pin that the health inputs are read in Step 3,
// read-only, and that Step 5 refuses removals when they show a client fault.

function clientFaultRule() {
  return subsection(section('Step 5'), 'The client-fault rule').replace(/\s+/g, ' ').trim()
}

test('Step 3 reads qBittorrent client health: dht_nodes and connection_status, and tracker messages of stuck torrents', () => {
  const s3 = section('Step 3')
  assert.match(s3, /`dht_nodes` and `connection_status` from `\/api\/v2\/transfer\/info`/)
  assert.match(s3, /tracker messages \(`\/api\/v2\/torrents\/trackers`\) of at least two stuck torrents \(all of them if fewer are stuck\)/)
})

test('Steps 1-4 name no qBittorrent or *arr write endpoint (the health read stays read-only)', () => {
  const early = ['Step 1', 'Step 2', 'Step 3', 'Step 4'].map(section).join('\n')
  const writes = /\/api\/v2\/(torrents\/(delete|pause|stop|resume|start|recheck|reannounce|add|setCategory)|app\/setPreferences)|\/history\/failed/g
  assert.deepEqual(early.match(writes) ?? [], [])
})

test('client-fault rule: stalled is not proof of a dead release; dht_nodes 0 or a shared tracker error blocks removal and blocklist', () => {
  const rule = clientFaultRule()
  assert.match(rule, /A stuck or stalled state does not prove that a release is dead/)
  assert.match(rule, /If `dht_nodes` is 0, `connection_status` is `disconnected`, or at least two stuck torrents share one tracker error, report the client fault and do not remove or blocklist these torrents while it holds/)
})

test('client-fault rule: marking a grab failed through /history/failed counts as a removal', () => {
  assert.match(clientFaultRule(), /`\/history\/failed` blocklists it and starts a re-search, so treat that as a removal/)
})

test('every health field the client-fault rule tests is collected in Step 3 (no verdict on an unread input)', () => {
  // A backticked word after "is " is a value (`disconnected`), not a field name.
  const used = [...clientFaultRule().matchAll(/(?<!is )`([a-z_]+)`/g)].map((m) => m[1])
  assert.ok(used.includes('dht_nodes'), `rule tests no backticked health field; saw ${used.join(', ')}`)
  assert.ok(used.includes('servererror'), `rule tests no SABnzbd server field; saw ${used.join(', ')}`)
  assert.match(clientFaultRule(), /queue-level `paused` of true/)
  for (const f of used) assert.ok(section('Step 3').includes(`\`${f}\``), `rule uses \`${f}\`, which Step 3 never reads`)
  assert.match(section('Step 3'), /tracker messages/)
})

test('no fix bullet marks a grab failed (a blocklist and re-search by another name)', () => {
  const s5 = section('Step 5')
  const fixes = ['Queue fixes', 'Library fixes', 'Housekeeping'].flatMap((t) => bullets(subsection(s5, t)))
  assert.ok(fixes.length >= 20, `only ${fixes.length} fix bullets found; the scan is not seeing Step 5`)
  for (const b of fixes) assert.doesNotMatch(b, /\/history\/failed|mark(ed|s)? (it |the grab )?(as )?failed/i, b)
})

// Proposal for the maker: the rule as written cannot tell "DHT is off" from "DHT is
// broken".
test('PROPOSED CONTRACT: the client-fault rule tells DHT turned off (private trackers) from DHT with no nodes', { todo: true }, () => {
  assert.match(clientFaultRule(), /DHT is (off|disabled)|private torrent|private tracker/i)
})

test('client-fault rule gives connection_status a meaning: `disconnected` is a client fault', () => {
  assert.match(clientFaultRule(), /`connection_status` is `disconnected`/)
})

test('"Remove and block" defers to the client-fault rule', () => {
  const para = queueFixes().split(/\n\s*\n/).find((p) => p.startsWith('"Remove and block" means'))
  assert.ok(para, 'no "Remove and block" paragraph in Queue fixes')
  assert.match(para, /Apply the client-fault rule first/)
  assert.match(queueFix('Stalled.'), /Apply the client-fault rule/)
})

// --- SABnzbd: allow-listed reads, report-only faults --------------------------
//
// SABnzbd writes are plain GET calls (mode=pause, mode=set_config, and a name=
// parameter on a read mode), so the -X POST/PUT/DELETE guard cannot see them.
// An allow-list of read modes catches writes that a deny-list would have to name.

test('Steps 1-4 call SABnzbd only through allow-listed read modes, with no name= or value= parameter', () => {
  const early = ['Step 1', 'Step 2', 'Step 3', 'Step 4'].map(section).join('\n')
  const reads = new Set(['queue', 'history', 'status', 'warnings', 'get_config'])
  for (const m of early.matchAll(/mode=([a-z_]+)/g)) assert.ok(reads.has(m[1]), `mode=${m[1]} is not an allow-listed SABnzbd read`)
  for (const m of ['queue', 'history', 'status', 'warnings']) assert.match(early, new RegExp(`mode=${m}\\b`), `Steps 1-4 never read mode=${m}`)
  assert.doesNotMatch(early, /\bname=\w/)
  assert.doesNotMatch(early, /\bvalue=/)
  // A bare get_config returns the whole config, API keys in clear text.
  for (const m of early.matchAll(/mode=get_config/g)) {
    // The call must end after the key: a trailing `&section=servers` or second keyword widens the read.
    assert.match(early.slice(m.index + m[0].length), /^&section=misc&keyword=(complete_dir|download_dir)(?![\w&=])/,
      'a mode=get_config call is not limited to the misc keys complete_dir and download_dir')
  }
})

// The Steps 1-4 test above cannot see Steps 5-7. SABnzbd faults are report-only and
// fakes leave SABnzbd through the Sonarr or Radarr queue, so no step may call a
// SABnzbd write: a later step that adds one must change this test on purpose.
test('no step anywhere in the skill calls a SABnzbd write mode or passes name= or value=', () => {
  const reads = new Set(['queue', 'history', 'status', 'warnings', 'get_config'])
  const modes = [...skill.matchAll(/mode=([A-Za-z_]+)/g)].map((m) => m[1])
  assert.ok(modes.length >= 5, `only ${modes.length} mode= calls found; the scan is not seeing the SABnzbd reads`)
  for (const m of modes) assert.ok(reads.has(m), `mode=${m} is not an allow-listed SABnzbd read`)
  assert.doesNotMatch(skill, /\bname=\w/)
  assert.doesNotMatch(skill, /\bvalue=/)
})

test('the SABnzbd seeding-guard pass does not waive the link-count check', () => {
  const guard = libraryFix('Seeding guard.')
  assert.match(guard, /deferred/)
  const usenet = guard.split(/(?<=\.) /).find((s) => /SABnzbd/.test(s))
  assert.match(usenet, /link count/)
})

test('the SABnzbd status read keeps only the listed fields (the response carries the API key)', () => {
  assert.match(section('Step 3'), /mode=status[^.]*(only these fields|drop|filter|never print|API key)/i)
})

test('Step 1: a GET is not read-only by itself, and the config read is two misc keys, never the whole config', () => {
  const s1 = section('Step 1')
  assert.match(s1, /SABnzbd API writes are GET calls; a GET is not read-only by itself/)
  assert.ok(s1.includes('only the `misc` keys `complete_dir` and `download_dir`'), 'Step 1 does not limit get_config to the two misc keys')
  assert.match(s1, /never the whole config/)
})

test('Step 3 reads the SABnzbd queue, failed history, server status, and warnings, with every field the faults use', () => {
  const s3 = section('Step 3')
  assert.ok(s3.includes('mode=history&failed_only=1&limit=50'), 'no bounded failed-history read')
  assert.ok(s3.includes('mode=status&skip_dashboard=1'), 'no server-status read')
  assert.ok(s3.includes('never with a `name=` parameter'), 'Step 3 does not ban the name= parameter')
  for (const f of ['status', 'percentage', 'cat', 'labels', 'fail_message', 'category', 'completed', 'servername', 'serveractive', 'servererror', 'text']) {
    assert.ok(s3.includes(`\`${f}\``), `Step 3 does not read \`${f}\``)
  }
})

test('client-fault rule: a usenet server error blocks removal and blocklist of failed SABnzbd jobs', () => {
  assert.match(clientFaultRule(), /report it, and do not remove or blocklist failed SABnzbd jobs while it holds/)
})

test('Stalled row names the SABnzbd faults, and the Download folders leftover counts SABnzbd jobs', () => {
  const stalled = subsection(section('Step 4'), 'Queue and downloads').split('\n').find((l) => l.startsWith('| Stalled |'))
  assert.ok(stalled, 'no Stalled row in "Queue and downloads"')
  assert.match(stalled, /SABnzbd/)
  assert.ok(stalled.includes('`Failed`'), 'Stalled row does not name `Failed`')
  assert.ok(stalled.includes('`Paused`'), 'Stalled row does not name `Paused`')
  const body = subsection(section('Step 4'), 'Leftovers from deleted media')
  assert.match(body, /^\| Download folders \| Files or folders that no torrent, no SABnzbd job, and no queue item holds\. \|$/m)
  const rows = body.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| Place |'))
  assert.equal(rows.length, 6, `leftovers table has ${rows.length} rows, not 6`)
})

test('seeding guard: a file that only SABnzbd downloaded passes the guard', () => {
  const guard = libraryFix('Seeding guard.')
  assert.match(guard, /Record the file as deferred/)
  assert.match(guard, /A usenet import is a move with no seeding, so a file that only SABnzbd downloaded passes the guard when its link count is 1\./)
})

test('Audio row: only commentary or audio-description audio left is missing main audio, never a default-flag fix; the fix checks the remux allow-list', () => {
  const audio = section('Step 4').split('\n').find((l) => l.startsWith('| Audio |'))
  assert.ok(audio.includes('`zxx`'), 'Audio row does not name `zxx`')
  assert.match(audio, /never a default-flag fix/)
  assert.doesNotMatch(audio, /Needs your decision/)
  const broken = libraryFix('Missing main audio, or a corrupt file.')
  assert.match(broken, /First read the language allow-list of the remux tool/)
  assert.match(broken, /If the tool strips the main audio again, make no delete and no search, and report it/)
})

// --- Acting without a question, under hard limits -----------------------------
//
// Each test below pins one condition of the act rule, the closed delete list, or a
// hard limit. A pass proves only that the text states the rule.

const act = () => section('When to act and when to ask')
const flat = (s) => s.replace(/\s+/g, ' ')

const DELETE_TAGS = ['replaced', 'rule-b', 'queue-removal', 'not-wanted', 'download-leftover',
  'empty-folder', 'mp4-original', 'remux-temp', 'failed-replacement', 'housekeeping', 'seed-expired']

test('act rule: three conditions, recoverable defined, and the only question before the report', () => {
  const a = flat(act())
  assert.match(a, /Act with no question when all three of these conditions are true/)
  assert.match(a, /1\. Evidence proves the fault\./)
  assert.match(a, /A name or a guess is not\./)
  assert.match(a, /2\. The target state, or a recorded preference, gives one answer\./)
  assert.match(a, /3\. The change is recoverable: undo data is recorded, and no user state is lost\./)
  assert.match(a, /"The stack can download it again" does not make a change recoverable/)
  assert.match(a, /A config value that you write back is recoverable only when memory or the vault records the target value/)
  assert.match(a, /Apply the three conditions to a fault that Step 5 does not list/)
  assert.match(a, /\*\*The only question before the report\*\* is the Step 1 question about missing setup facts/)
  assert.match(a, /If a condition fails, do all other work first\. Then put the item under "Needs your decision"/)
})

test('resume-point rule: active sessions, a failed read, Infuse over SMB; Step 3 reads it; renames, MP4s, and series folders obey it', () => {
  const a = flat(act())
  assert.match(a, /Rename, move, or remux an item only when no Jellyfin user has a resume point on it and no current session plays it/)
  assert.match(a, /A failed read counts as a resume point/)
  assert.match(a, /If Infuse reads the library over SMB, put each rename, move, and remux under "Needs your decision"/)
  assert.match(a, /played status of a renamed or moved item can reset/)
  const s3 = section('Step 3')
  assert.match(s3, /each Jellyfin user in every library/)
  assert.ok(s3.includes('`Filters=IsResumable`'), 'Step 3 does not read IsResumable items')
  assert.ok(s3.includes('`Fields=Path`'), 'Step 3 does not ask for item paths')
  assert.ok(s3.includes('`/Sessions`'), 'Step 3 does not read the active sessions')
  for (const t of ['Name faults.', 'MP4 that needs a flag or tag change.', 'Series folders.']) {
    assert.match(libraryFix(t), /resume-point rule/, `"${t}" does not apply the resume-point rule`)
  }
  assert.match(section('Step 7'), /played status can reset/)
})

test('standing answers: the user\'s words name the class; date, class, and wording; a hard-limit answer covers one item', () => {
  const a = flat(act())
  assert.match(a, /Record a standing answer only when the words of the user name the class of fault/)
  assert.match(a, /Never infer one from approvals of single items/)
  assert.match(a, /Each entry holds the date, the class, and the exact words of the user/)
  assert.match(a, /A standing answer for a hard-limit item covers that one item only/)
  assert.match(a, /The report lists each standing answer that the run used, and how to revoke it/)
  const s7 = flat(section('Step 7'))
  assert.match(s7, /List each standing answer that the run used, and how to revoke it/)
  assert.match(s7, /under the standing-answer rules/)
})

test('closed delete list: exactly the eleven tags, and any other delete goes to the user', () => {
  const body = subsection(act(), 'The deletes this skill can do')
  assert.match(body, /^\| Tag \| Delete \| Ruled by \|$/m)
  const tags = body.split('\n').filter((l) => l.startsWith('| `')).map((l) => l.split('|')[1].trim().replace(/^`|`$/g, ''))
  assert.equal(new Set(tags).size, tags.length, `a tag has two rows: ${tags.join(', ')}`)
  assert.deepEqual([...tags].sort(), [...DELETE_TAGS].sort())
  assert.match(flat(body), /These deletes are allowed because the owner approved each one by name\. Any other delete goes under "Needs your decision"\./)
})

test('closed delete list: every Step 5 fix bullet that deletes, removes, rotates, or recycles names a listed tag', () => {
  // Synonyms too: a new bullet that says "trash", "purge", or `rm` deletes just the same.
  const verbs = /\b(delete|remove|removeFromClient|rotate|recycle|trash|purge|wipe|unlink|drop|rm)\b/i
  const s5 = section('Step 5')
  // The one named undo outside the list: the webhook restore takes back the
  // notification it created. Only that exact clause, in only that bullet, is exempt.
  const UNDO = 'delete the notification that this run created'
  let checked = 0
  for (const t of ['Stack fixes', 'Queue fixes', 'Library fixes', 'Housekeeping']) {
    for (const raw of bullets(subsection(s5, t))) {
      const b = raw.startsWith('**Webhook restore.**') ? raw.replace(UNDO, '') : raw
      if (!verbs.test(b)) continue
      checked++
      const used = [...b.matchAll(/`([a-z0-9-]+)`/g)].map((m) => m[1]).filter((x) => DELETE_TAGS.includes(x))
      assert.ok(used.length > 0, `${t}: a bullet deletes or removes with no tag from the closed list: ${b.slice(0, 100)}`)
    }
  }
  assert.ok(checked >= 9, `only ${checked} delete bullets found; the scan is not seeing Step 5`)
  assert.equal(s5.split(UNDO).length - 1, 1, 'the webhook undo clause is not stated exactly once in Step 5')
  assert.ok(bullets(subsection(s5, 'Stack fixes')).some((b) => b.startsWith('**Webhook restore.**') && b.includes(UNDO)),
    'the webhook undo clause is not in the Webhook restore bullet')
  assert.match(flat(subsection(act(), 'The deletes this skill can do')),
    /One undo is not on this list, because it deletes no user data: "Webhook restore" in "Stack fixes" can delete the notification that this run created, when its test fails\./)
  // A tag in parentheses is a delete label: it must be on the list.
  for (const m of s5.matchAll(/\(`([a-z0-9-]+)`\)/g)) assert.ok(DELETE_TAGS.includes(m[1]), `Step 5 uses the unlisted tag \`${m[1]}\``)
})

test('hard limits: each limit is present, with the host-level list and the credential scope', () => {
  assert.match(flat(hardLimits()), /put each one under "Needs your decision"/)
  for (const t of ['The only copy.', 'Money and credentials.', 'Policy and taste.', 'Remove or unmonitor a series or movie',
    'Turn on monitoring', 'Restart any container.', 'Outside the stack, and host-level changes.', 'A fix that failed two times']) hardLimit(t)
  const host = hardLimit('Outside the stack, and host-level changes.')
  assert.match(host, /Host-level means the OS, the NAS task scheduler, sysctl, packages, and the Docker engine\./)
  assert.match(host, /Any other change in a compose file is also a decision for the user/)
  const money = hardLimit('Money and credentials.')
  assert.match(money, /Never create, change, or enter an account credential/)
  assert.match(money, /copy an existing local API key between stack apps to restore a recorded integration/)
  assert.match(money, /Never print it, and never store it in the run folder/)
  const policy = hardLimit('Policy and taste.')
  for (const re of [/Quality profiles and scores/, /custom format or release profile/, /indexer or a subtitle provider that you add or remove/,
    /Jellyfin plugin or library setting/, /re-encode/, /moves between libraries, or a change of its series type/]) assert.match(policy, re)
  assert.match(hardLimit('Restart any container.'), /Never restart Jellyfin while a session is active/)
  assert.match(hardLimit('A fix that failed two times'), /in one run\. For wrong-language removals, the count runs across the 5 kept run folders/)
})

test('rule-(b) evidence: size and runtime, keyframe samples, cannot-evaluate codecs, runtime exclusions, commentary, monitored only', () => {
  const only = hardLimit('The only copy.')
  assert.match(only, /\(a\) `replaced`: a replacement for the same item is imported and passed Step 6/)
  assert.match(only, /no video stream, or it is under 50 MB and claims a runtime of more than 20 min/)
  assert.match(only, /three 60-second samples \(start, middle, end\)/)
  assert.match(only, /Decode each sample from the nearest keyframe\. Decode only the first video stream and the default audio/)
  assert.match(only, /Timestamp, DTS, subtitle, and attachment messages do not count/)
  assert.match(only, /cannot decode the codec, the result is "cannot evaluate"\. It is never fake or corrupt/)
  assert.match(only, /two signals out of these three/)
  assert.match(only, /more than 25% different from the Sonarr or Radarr metadata runtime/)
  assert.match(only, /does not exist when the metadata runtime is 0 or missing, or when the file name or container title names an edition/)
  assert.match(only, /\*\*Broken:\*\* the only audio left is commentary/)
  assert.match(only, /On an unmonitored item, a case \(b\) delete goes under "Needs your decision"/)
  assert.match(section('Step 3'), /three decode samples/)
  const broken = libraryFix('Missing main audio, or a corrupt file.')
  assert.match(broken, /the item is monitored, delete the file through Sonarr or Radarr \(`rule-b`\) and start a search/)
})

test('wrong language is defined once, in the target state; Steps 4 and 5 refer to it; macrolanguage and und rules', () => {
  const def = 'a file or release has no audio track in the original language, under the evidence rules in the track policy'
  assert.equal(skill.split(def).length - 1, 1, 'the wrong-language definition is not stated exactly once')
  assert.ok(section('The target state').includes(`**Wrong language** means: ${def}`), 'the definition is not in the target state')
  const row = subsection(section('Step 4'), 'Queue and downloads').split('\n').find((l) => l.startsWith('| Wrong language |'))
  assert.ok(row, 'no Wrong language row')
  assert.match(row, /as defined in "The target state"/)
  assert.match(row, /A missing English subtitle is not a queue fault/)
  assert.match(queueFix('Wrong release, wrong language, fake.'), /as defined in "The target state"/)
  const policy = flat(subsection(section('Step 4'), 'The track policy'))
  assert.match(policy, /Macrolanguage codes count as a match \(zho\/yue\/cmn, nor\/nob\/nno, fil\/tgl\)/)
  assert.match(policy, /`und` is never a match/)
})

test('Manual Import goes only into items with no file, with explicit IDs and an explicit importMode', () => {
  const b = queueFix('Import blocked, identity proven.')
  assert.match(b, /Manual Import by download ID, with explicit IDs/)
  assert.match(b, /Import only into episodes or movies that have no file/)
  assert.match(b, /Set `importMode` explicitly: `copy` for torrents, `move` for usenet/)
})

test('identity: an independent signal for identity blocks, "not proven" only after the mapping fails, and the stop above 3', () => {
  const p = queueFix('Import blocked, identity proven.')
  assert.match(p, /\("matched by ID", "unexpected considering"\), the episode title or the air date in the file name must also agree, for every series/)
  const n = queueFix('Import blocked, identity not proven.')
  assert.match(n, /If the mapping finds exactly one episode, and ffprobe shows a real video of normal length with audio in the original language, import/)
  assert.match(n, /If the parse API and the mapping both fail, the identity is not proven/)
  assert.match(n, /maps to an episode that already has a file counts as not proven/)
  assert.match(n, /more than 3 identity failures for a series, make no removals for that series/)
  assert.match(n, /manual matching, put the unmatched items under "Needs your decision", with no blocklist/)
  assert.match(subsection(section('Step 4'), 'Queue and downloads'), /Count the identity failures for each series before Step 5/)
})

test('complete torrents keep seeding (removeFromClient=false), and a cleanup gap is one policy item', () => {
  const q = flat(queueFixes())
  assert.match(q, /Use `removeFromClient=false` for every other complete torrent, so that it keeps seeding/)
  assert.match(q, /If the recorded seed cleanup does not act on torrents that have no queue row, keep those torrents seeding anyway/)
  assert.match(q, /as one policy item/)
  const s3 = section('Step 3')
  assert.ok(s3.includes('`max_seeding_time_enabled`') && s3.includes('`max_ratio_enabled`'), 'Step 3 does not read the share limits')
})

test('removals use skipRedownload=true; searches are monitored-only and one at a time', () => {
  const q = flat(queueFixes())
  assert.match(q, /All removals go through the Sonarr or Radarr queue, with `skipRedownload=true`/)
  assert.match(q, /Run searches one at a time, and only for monitored items/)
  assert.match(queueFix('Failed SABnzbd job.'), /monitored items only/)
})

test('the known-bad list is user-curated; proposals cite two run folders; the skill names no release group', () => {
  const b = queueFix('Bad release groups.')
  assert.match(b, /The known-bad list belongs to the user, and only the user adds a group to it/)
  assert.match(b, /propose it under "Needs your decision"/)
  assert.match(b, /Cite the two run folders/)
  assert.match(b, /Wrong-language and identity failures never count toward this/)
  assert.match(subsection(section('Step 4'), 'Queue and downloads'), /known-bad list of the user/)
  // The clone-group pitfall stays generic. This file must not name a group either,
  // so the check looks for any all-caps token in front of "clone group(s)".
  assert.match(section('Known pitfalls'), /^- Clone groups that copy the name of a known movie release group/m)
  assert.doesNotMatch(skill, /\b[A-Z0-9]{2,}\s+clone groups?\b/)
})

test('subtitle thresholds: 40% / 10% within one codec family; 3 and 0.5 events per minute; a single bitmap track is left as is', () => {
  const policy = flat(subsection(section('Step 4'), 'The track policy'))
  assert.match(policy, /`ffprobe -count_packets`/)
  assert.match(policy, /A bitmap track counts each cue two times/)
  assert.match(policy, /Compare tracks within one codec family only: text with text, bitmap with bitmap/)
  assert.match(policy, /at least 40% of the event count of the largest track in the same language is full\. A track under 10% is forced or signs/)
  assert.match(policy, /A single text track in a language: at least 3 events per minute of runtime is full, and under 0\.5 is forced or signs/)
  assert.match(policy, /A single bitmap track in a language goes under "Left as is"/)
})

test('untagged tracks: a stop-word match tags a subtitle, bitmap stays untagged, audio needs the *arr record', () => {
  const policy = flat(subsection(section('Step 4'), 'The track policy'))
  assert.match(policy, /text sample of the first 10 to 15 minutes/)
  assert.match(policy, /Tag the track only on a clear stop-word match for one language/)
  assert.match(policy, /PGS and VobSub tracks give no text sample, so they stay untagged/)
  assert.match(policy, /\*\*Untagged audio\.\*\* It gets the original language only when the Sonarr or Radarr record for that file agrees/)
  assert.match(policy, /A fictional or non-linguistic track never gets a real language tag/)
  assert.match(policy, /A track title is a reason to take a sample, not a reason to retag/)
})

test('MP4 remux order: resume check first, explicit flags, duration within 1 s, and `remux-temp` on failure', () => {
  const b = libraryFix('MP4 that needs a flag or tag change.')
  const order = ['resume-point rule first', 'seeding guard', '`mkvmerge`', 'hidden temp file in the same folder', 'duration (within 1 s)',
    'hearing-impaired flags explicitly', 'Rename the temp file', 'Delete the MP4 (`mp4-original`)', 'rescan', '(`remux-temp`)']
  let at = -1
  for (const p of order) {
    const i = b.indexOf(p, at + 1)
    assert.ok(i > at, `"${p}" is missing or out of order in the MP4 bullet`)
    at = i
  }
  assert.match(section('Step 6'), /After a remux, check the streams, the flags, and the duration \(within 1 s\)\. Make sure that the MP4 is gone and that no temp file is left/)
  assert.match(flat(section('Known pitfalls')), /`mkvmerge` can turn on the default flag on more than one track and drop the hearing-impaired flag/)
})

test('orphans, broken sidecars, and the files of empty folders go to the run folder; a broken sidecar is defined', () => {
  assert.match(libraryFix('Subtitle files.'), /Orphans and broken sidecars: move them to `<run folder>\/orphans\/`/)
  assert.match(libraryFix('Subtitle files.'), /A broken sidecar also gets a Bazarr search/)
  assert.match(libraryFix('Leftovers.'), /Move its subtitles, `\.nfo` files, and images to `<run folder>\/orphans\/`/)
  const row = section('Step 4').split('\n').find((l) => l.startsWith('| Sidecars |'))
  assert.match(row, /A sidecar is broken when ffprobe counts zero events in it, or cannot parse it/)
  assert.match(row, /A sidecar with an encoding other than UTF-8 is not broken/)
})

test('download leftovers: older than 24 h and not in an incomplete folder; torrents of deleted media go to the user', () => {
  const b = libraryFix('Leftovers.')
  assert.match(b, /older than 24 h and outside an incomplete folder \(`download-leftover`\)/)
  assert.match(b, /A torrent of deleted media goes to "Needs your decision"/)
})

test('original-audio grab: approved with no rejections, a recycle bin, a query-cap deferral, and the recycle-bin restore', () => {
  const b = libraryFix('No audio in the original language.')
  assert.match(b, /release as `approved`, with no `rejections`, and its `languages` include the original language/)
  assert.match(b, /A `recycleBin` is set/)
  assert.match(b, /The resume-point rule passes/)
  assert.match(b, /No Prowlarr indexer is at its query cap\. If one is, report a deferral/)
  assert.match(b, /only release search for the item in this run/)
  assert.match(b, /The old file is the `replaced` delete/)
  assert.match(b, /If the replacement fails Step 6, delete it through Sonarr or Radarr \(`failed-replacement`\)\. Then move the old file back from the recycle bin, and rescan/)
})

test('English audio is wanted at grab time only; English subtitles are required; the Bazarr search waits on provider limits', () => {
  const t = flat(section('The target state'))
  assert.match(t, /Audio in the original language is required/)
  assert.match(t, /English subtitles, embedded or sidecar, are required, also for titles with English audio/)
  assert.match(t, /English audio for a title in a different language is wanted\. It is a grab-time preference only\. It never replaces a file that has the required audio and subtitles/)
  assert.match(libraryFix('Missing English subtitles.'), /For a title with English audio, defer the search while a Bazarr provider is at its limit/)
  assert.match(section('Step 4'), /A title with no English audio, when it has the original audio and English subtitles/)
})

test('undo data: the record for each class, queue removals labeled a record, and no key in the run folder', () => {
  const u = subsection(section('Step 5'), 'Undo data')
  assert.match(u, /The run folder is on the host, outside the media share\. It holds no key\./)
  assert.match(u, /Create nothing under the library roots or the media share except library content/)
  assert.match(u, /Make no config backup by default/)
  const classes = u.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| Class |') && !l.startsWith('|-')).map((l) => l.split('|')[1].trim())
  assert.deepEqual(classes, ['Flag or tag edit', 'Rename or move', 'Manual Import', 'Unmanaged add', 'Jellyfin match apply', 'Seerr reset',
    'Orphans, broken sidecars, empty-folder files', 'Replacement', 'Queue removal', '`rule-b` delete', '`seed-expired` removal',
    'Compose or `.env` edit', 'Standing answers'])
  assert.match(u, /\| `seed-expired` removal \|[^\n]*Label it a \*\*record\*\*, not undo data\./)
  assert.match(u, /\| Compose or `\.env` edit \| Key name and old value, never a credential\. Also record it in memory\. \|/)
  assert.match(u, /\| `rule-b` delete \| Path, size, and the evidence\. Label it a \*\*record\*\*, not undo data\. \|/)
  assert.match(u, /\| Replacement \| Recycle-bin path, and the paths of both files \|/)
  assert.match(u, /\| Queue removal \|[^\n]*Label it a \*\*record\*\*, not undo data\./)
})

test('housekeeping runs in Step 5, and dated copies go only after an empty diff on the same current inputs', () => {
  const h = flat(subsection(section('Step 5'), 'Housekeeping'))
  assert.match(h, /takes the run ID as an argument, holds no key, and is outside the media share/)
  assert.match(h, /run the single copy and the newest dated copy on the same current inputs, and compare their plan output/)
  assert.match(h, /Never run a script that writes \(an edit, a removal, a move, or a delete\) for this test/)
  assert.match(h, /If the diff is empty, delete the dated copies/)
  assert.match(h, /If the outputs differ, or either script fails, keep the dated copies and report it/)
  assert.match(h, /Rotate the run folders to keep the newest 5 \(`housekeeping`\)/)
  const early = ['Step 1', 'Step 2', 'Step 3', 'Step 4'].map(section).join('\n')
  assert.doesNotMatch(early, /dated cop|Rotate/)
})

test('report: "Needs your decision" holds hard-limit and failed-condition items; 0 to 3 is a target, not a cap', () => {
  const s7 = flat(section('Step 7'))
  assert.match(s7, /\*\*Needs your decision:\*\* the hard-limit items, and the items that fail a condition of the act rule/)
  assert.match(s7, /The target is 0 to 3 items\. It is not a cap: never drop or downgrade a hard-limit item to meet it/)
})

test('Seerr sync: the scan runs after changes; an item is set to unknown only when it is truly missing', () => {
  const b = libraryFix('Seerr sync.')
  assert.match(b, /After renames, moves, and upgrades, run the Seerr `jellyfin-full-scan` job/)
  assert.match(b, /Set a Seerr item to unknown only when the item is truly missing from Jellyfin: it is not only unmatched \(no provider IDs\), and it is not a series that has only a TVDB ID/)
})

test('unmanaged folders: added unmonitored, with no search, only on exactly one title and year match', () => {
  const b = libraryFix('Unmanaged folder.')
  assert.match(b, /unmonitored, with no search and the recorded default profile/)
  assert.match(b, /only when the lookup returns exactly one match whose title and year agree/)
  assert.match(b, /If not, put it under "Needs your decision"/)
})

test('Step 3 reads every input that the act rule and the Step 5 fixes use', () => {
  const s3 = section('Step 3')
  for (const f of ['IsResumable', '`/Sessions`', '`recycleBin`', '`last_activity`', '`added_on`', '`num_complete`', '`runtime`', '`monitored`', '`hasFile`',
    'manual-import preview', 'parse result', 'Bazarr provider state', 'Prowlarr indexer status', 'three decode samples']) {
    assert.ok(s3.includes(f), `Step 3 does not read ${f}`)
  }
})

// --- Tester additions: cross-references, dead tags, and hard limits in Step 5 --
//
// An agent follows the "Ruled by" column to find the rule for each delete. A
// reference that names no heading or rule in the skill sends it nowhere.
test('every "Ruled by" cell of the delete list names a heading or a bold rule title that exists in the skill', () => {
  const body = subsection(act(), 'The deletes this skill can do')
  const header = body.split('\n').find((l) => l.startsWith('| Tag |'))
  assert.ok(header, 'no header row in the delete list')
  const cols = header.split('|').slice(1, -1).map((c) => c.trim())
  const at = cols.indexOf('Ruled by')
  if (at < 0) return // The column was dropped; nothing to resolve.
  const anchors = [
    ...[...skill.matchAll(/^#{2,3} (.+)$/gm)].map((m) => m[1].trim()),
    ...[...skill.matchAll(/^\s*- \*\*([^*]+)\*\*/gm)].map((m) => m[1].trim().replace(/[.:]$/, '')),
  ].filter((a) => a.length >= 4)
  const dangling = []
  for (const row of body.split('\n').filter((l) => l.startsWith('| `'))) {
    const cells = row.split('|').slice(1, -1).map((c) => c.trim())
    const ref = cells[at]
    if (!anchors.some((a) => ref.includes(a))) dangling.push(`${cells[0]} -> "${ref}"`)
  }
  assert.deepEqual(dangling, [], 'these "Ruled by" references resolve to no heading or rule in the skill')
})

test('every tag on the closed delete list is used by a rule outside the list itself (no dead tags)', () => {
  const rules = [hardLimits(), section('Step 5')].join('\n')
  for (const t of DELETE_TAGS) assert.ok(rules.includes(`\`${t}\``), `the tag \`${t}\` is on the list, but no Hard limit or Step 5 rule uses it`)
})

test('Step 5 fix bullets take no hard-limit action: no restart, no re-encode, no monitoring turned on, no item removed or unmonitored', () => {
  assert.match(flat(hardLimits()), /^\s*Do these only after the user answers, and put each one under "Needs your decision"/)
  assert.match(flat(hardLimits()), /There are only these exceptions: the two delete cases in "The only copy", the API-key copy in "Money and credentials", the restarts and starts that "Restart any container" lists, and the one compose edit in "Outside the stack, and host-level changes"/)
  const s5 = section('Step 5')
  const fixes = ['Queue fixes', 'Library fixes', 'Housekeeping'].flatMap((t) => bullets(subsection(s5, t)))
  const banned = [/\brestart/i, /\bre-?encode/i, /\bturn on monitoring|\bset (it )?monitored|\bmonitor (it|the item)\b/i,
    /\bunmonitor (it|the|a)\b/i, /\bremove (the|a|it from) (series|movie)\b|\bdelete the (series|movie)\b/i]
  for (const b of fixes) for (const re of banned) assert.doesNotMatch(b, re, b.slice(0, 120))
})

test('Step 5 subsections come in the order the step states: stack fixes, queue fixes, library fixes, then housekeeping', () => {
  const s5 = section('Step 5')
  assert.match(s5, /Do the stack fixes first, then the queue fixes, then the library fixes, then the housekeeping/)
  const order = [...s5.matchAll(/^### (.+)$/gm)].map((m) => m[1].trim())
  const pos = ['Stack fixes', 'Queue fixes', 'Library fixes', 'Housekeeping'].map((h) => order.indexOf(h))
  assert.ok(pos.every((p) => p >= 0), `Step 5 headings: ${order.join(', ')}`)
  assert.deepEqual([...pos].sort((a, b) => a - b), pos, `Step 5 headings out of order: ${order.join(', ')}`)
})

// Step 3 refers to its own "item 1", and Step 4 refers to "Step 3.5"; a gap or a
// repeat in the numbers points those references at the wrong item.
test('Steps 2 and 3 are numbered 1..N with no gap or repeat, so "item 1" and "Step 3.5" resolve', () => {
  for (const s of ['Step 2', 'Step 3']) {
    const nums = section(s).match(/^\d+(?=\. )/gm).map(Number)
    assert.deepEqual(nums, nums.map((_, i) => i + 1), `${s} numbers: ${nums.join(',')}`)
  }
  assert.match(section('Step 3'), /^1\. Run `ffprobe /m)
  assert.match(section('Step 3'), /^5\. Get the original language[^\n]*A series of type `anime` uses the anime policy/m)
})

test('API keys are read at run time and never written: Step 1, the run folder, and the credential limit agree', () => {
  const s1 = flat(section('Step 1'))
  assert.match(s1, /Read the API keys at run time/)
  assert.match(s1, /Write no file before Step 5/)
  assert.match(subsection(section('Step 5'), 'Undo data'), /It holds no key/)
  assert.match(hardLimit('Money and credentials.'), /never store it in the run folder/)
  assert.match(section('The stack'), /Never write a host name, an address, a key/)
})

// Proposals for the maker (todo: they do not fail the suite).
//
// The resume-point rule covers rename, move, and remux. A `rule-b` delete through
// Sonarr or Radarr removes the file too, but its bullet reads no resume point and
// no active session, so the skill can delete a file that a user is playing now.
test('a `rule-b` delete of a library video applies the resume-point rule (no active session plays it)', () => {
  assert.match(libraryFix('Missing main audio, or a corrupt file.'), /resume-point rule|current session/)
})

// `replaced` needs a recycle bin (the original-audio grab checks `recycleBin`), but
// `rule-b` does not, and the Undo data table has no row for it: with no recycle bin
// the delete is permanent and leaves no record of what was deleted or why.
test('a `rule-b` delete goes to the recycle bin or leaves a record (path, size, evidence)', () => {
  const b = libraryFix('Missing main audio, or a corrupt file.')
  const u = subsection(section('Step 5'), 'Undo data')
  assert.ok(/recycle/i.test(b) || /^\| [^|]*(rule-b|Only-copy delete|Library video delete)[^|]* \|/m.test(u),
    'the rule-b delete needs a recycle bin, or a row in Undo data')
})

// The reproduce test runs two copies of a helper script on live inputs. Helper
// scripts for these APIs can write (queue removals, mkvpropedit), so a write
// helper would act twice.
test('the housekeeping reproduce test runs only helper scripts that are read-only', () => {
  assert.match(flat(subsection(section('Step 5'), 'Housekeeping')), /read-only|only (a|the) read helper|dry[- ]run/i)
})

// --- Stack health: the VPN, seeding, usenet first, indexers, and helpers ------
//
// Each test below pins one rule of the stack health checks and the stack fixes.
// A pass proves only that the text states the rule. It does not prove that
// `tunnel_up`, `forwarded_port`, `current_network_interface`, the NetworkMode
// format, or the Gluetun updater exist on the running versions.

const STACK_CHECKS = ['VPN leak', 'VPN tunnel', 'VPN port', 'Seed lifecycle', 'Stalled torrents', 'Usenet first', 'Usenet servers',
  'Indexers', 'Subtitle providers', 'Searches and imports', 'Helper jobs', 'Disk and containers']

const stackHealth = () => subsection(section('Step 4'), 'Stack health')
function stackHealthRows() {
  const rows = {}
  for (const line of stackHealth().split('\n')) {
    if (!line.startsWith('| ') || line.startsWith('| Check |')) continue
    const cells = line.split('|').slice(1, -1).map((c) => c.trim())
    assert.equal(cells.length, 4, `a Stack health row has ${cells.length} cells: ${line.slice(0, 80)}`)
    assert.ok(!(cells[0] in rows), `${cells[0]} has two rows in Stack health`)
    rows[cells[0]] = { pass: cells[1], fault: cells[2], cannot: cells[3] }
  }
  return rows
}
const stackFixes = () => subsection(section('Step 5'), 'Stack fixes')
const stackFix = (title) => {
  const b = bullets(stackFixes()).find((x) => x.startsWith(`**${title}`))
  assert.ok(b, `no "${title}" bullet in Stack fixes`)
  return b
}
// Raw text of one top-level bullet, nested lines kept, for order and count checks.
const rawBullet = (body, title) => {
  const b = body.split(/^- /m).find((x) => x.startsWith(`**${title}`))
  assert.ok(b, `no "${title}" bullet`)
  return b
}
const inOrder = (text, parts, what) => {
  let at = -1
  for (const p of parts) {
    const i = text.indexOf(p, at + 1)
    assert.ok(i > at, `"${p}" is missing or out of order in ${what}`)
    at = i
  }
}

test('stack table: Gluetun, the queue cleaner, and the remux tool have rows; the body uses role names only', () => {
  const rows = stackRows()
  assert.match(rows.Gluetun.job, /VPN tunnel for qBittorrent/)
  assert.match(rows.qBittorrent.use, /`torrents\/delete` with `deleteFiles=true`/)
  for (const app of ['Cleanuparr', 'Muxarr']) {
    assert.equal(skill.split(app).length - 1, 1, `${app} is named outside its stack row`)
  }
  assert.match(skill, /the queue cleaner/)
  assert.match(skill, /the remux-on-import tool/)
})

test('description names Gluetun and the stack health areas, under the limit', () => {
  const d = frontmatter(skill).description
  assert.match(d, /Gluetun VPN tunnel/)
  assert.match(d, /torrent seeding and cleanup/)
  assert.match(d, /usenet-first settings/)
  assert.match(d, /indexer and provider health in Prowlarr, SABnzbd, and Bazarr/)
  assert.ok(d.length <= 1024, `description is ${d.length} characters`)
})

test('target state: VPN, usenet first, seed then remove, and working indexers and providers', () => {
  const t = flat(section('The target state'))
  assert.match(t, /\*\*VPN\.\*\* All torrent traffic goes through the Gluetun tunnel\. If the tunnel is down, no torrent traffic flows\./)
  assert.match(t, /\*\*Usenet first\.\*\*/)
  assert.match(t, /\*\*Seed, then remove\.\*\* A complete torrent seeds until its seed limit/)
  assert.match(t, /\*\*Indexers and providers work\.\*\* An expired account or a rejected login goes to the user first/)
})

test('scope: each scope includes the stack health checks, and no health argument exists', () => {
  const scope = section('Scope')
  assert.match(scope, /Each scope includes the stack health checks/)
  assert.doesNotMatch(scope, /^- `health`/m)
  assert.doesNotMatch(frontmatter(skill).description, /'health'/)
})

test('leak check: it runs before every other host read, and reads exit_ip only inside the current Gluetun namespace', () => {
  const s1 = flat(section('Step 1'))
  assert.match(s1, /\*\*The leak check\.\*\* Do it as soon as you know how to reach the host, before every other read on the host/)
  assert.match(s1, /Read the `NetworkMode` of each dependent \(`docker inspect --format '\{\{\.HostConfig\.NetworkMode\}\}'`\) and the ID of the current Gluetun container \(`docker inspect --format '\{\{\.Id\}\}'`\)/)
  assert.match(s1, /Read the exit IP in each IP family that counts, inside Gluetun \(`docker exec`\)\. Read it only when `NetworkMode` is `container:<current Gluetun ID>`\. An IP family that does not count is not read and not judged/)
  assert.match(s1, /Read `wan_ip` in IPv4 and in IPv6: the public IP of the host, from the recorded IP-echo services, outside the tunnel/)
  assert.match(s1, /the route through Gluetun|routes through the network namespace of Gluetun/)
})

test('the one early write: the exact triggers, the route-on-record condition, and the marker', () => {
  const ew = flat(earlyWrite())
  assert.match(ew, /stop that container at once \(`docker stop`\)/)
  const s1 = flat(section('Step 1'))
  assert.match(s1, /\*\*Leak:\*\* `NetworkMode` is `host`, `bridge`, `default`, a named network, or `container:<ID>` of a running container that is not the current Gluetun\. Or the family result is equal in any IP family that counts/)
  assert.match(s1, /The `NetworkMode` part applies only when memory records that the dependent routes through the network namespace of Gluetun\. If that is not on record, it is a missing fact for the Step 1 question/)
  assert.match(ew, /If the route of a dependent is a Leak while it runs, apply the standing stop rule of "Stack fixes" now/)
  assert.match(ew, /write its marker \(`qbittorrent-stopped-by-audit` or `sabnzbd-stopped-by-audit`\) to the run folder/)
  assert.match(ew, /This is the only write before Step 5\. Start a dependent again only in Step 5, after the VPN checks pass/)
})

test('leak check: a gone Gluetun container and a failed read are cannot evaluate, with no stop and every torrent action held', () => {
  const s1 = flat(section('Step 1'))
  // Updated: the paragraph covers each dependent; a running SABnzbd returns through the ladder step 4 `up`.
  assert.match(s1, /If `NetworkMode` is `container:<ID>` of a container that no longer exists, or of a stopped container that is not Gluetun, the dependent is offline\. That is not a Leak, and the result is cannot evaluate\. Do not stop the dependent\. If the dependent runs, the VPN ladder reattaches it in Step 5: qBittorrent through ladder steps 1 and 6, and SABnzbd through the `up` of ladder step 4\. If it is stopped on purpose and no open marker exists, report it\. The audit does not start it/)
  assert.match(s1, /If the leak check cannot be evaluated, do not stop qBittorrent\. Hold the torrent actions as "Stack fixes" says, and put the item first in the report/)
  assert.match(flat(stackFixes()), /If the leak check gave cannot evaluate, hold the queue and seed torrent actions until the qBittorrent-side check passes\. Put the item first in the report\. The hold does not stop qBittorrent, and it does not block the VPN ladder/)
})

test('the qbittorrent-stopped-by-audit marker: written on each stop, closed with a start time, and in the report', () => {
  const marker = '`qbittorrent-stopped-by-audit`'
  assert.match(flat(section('Step 1')), /Write no file before Step 5, except the marker of the one early write/)
  assert.match(stackFix('Start a Gluetun dependent safely.'), /If the dependent-side check passes, keep the dependent running, and write the start time into the marker\. The outcome is "started"/)
  const earlier = stackFix('qBittorrent stopped by an earlier audit.')
  assert.ok(earlier.includes(`${marker} marker with no start time (an open marker). A marker that holds a start time no longer counts`))
  assert.match(earlier, /If qBittorrent is stopped, first read its start time/)
  assert.match(earlier, /Otherwise, do the Gluetun-side check\. If it passes, run "Start a Gluetun dependent safely"\. If it fails, use the VPN ladder/)
  assert.doesNotMatch(earlier, /docker start/, 'the marker bullet starts qBittorrent itself')
  assert.ok(stackFix('VPN ladder.').includes(`stop qBittorrent (\`docker stop\`), and write the ${marker} marker`))
  assert.ok(hardLimit('Restart any container.').includes(`The start of a dependent that has an open marker (${marker} or \`sabnzbd-stopped-by-audit\`), only through the "Start a Gluetun dependent safely" procedure`))
  assert.match(flat(section('Step 7')), /A dependent \(qBittorrent or SABnzbd\) is still stopped by the audit, and why/)
})

test('Stack health table: exact header, exactly the twelve checks, four non-empty cells, and what each pass proves', () => {
  assert.match(stackHealth(), /^\| Check \| Pass \| Fault \| Cannot evaluate \|$/m)
  const rows = stackHealthRows()
  assert.deepEqual(Object.keys(rows), STACK_CHECKS)
  for (const [name, r] of Object.entries(rows)) {
    for (const [col, v] of Object.entries(r)) {
      assert.ok(v.length > 0, `${name}: empty ${col} cell`)
      assert.doesNotMatch(v, /^unchanged\.?$/i, `${name}: the ${col} cell says nothing`)
    }
    assert.match(r.pass, /Proves: /, `${name}: the Pass cell does not say what a pass proves`)
  }
  assert.ok(!('VPN servers' in rows), 'the VPN servers row was cut')
})

test('Stack health rules: fault wins, cannot evaluate is never a pass, outcomes not runs, and qBittorrent rows after the early write', () => {
  const r = flat(stackHealth())
  assert.match(r, /Each check gives one result: pass, fault, or cannot evaluate/)
  assert.match(r, /If a row matches both Pass and Fault, the result is fault/)
  assert.match(r, /Cannot evaluate is reported, with the reason\. It is never counted as a pass/)
  assert.match(flat(section('Step 7')), /Cannot evaluate is never counted as a pass/)
  assert.match(r, /Each row judges an outcome\. Only the Helper jobs row judges if a helper ran/)
  assert.match(r, /After the early write, each row that reads qBittorrent \(VPN tunnel, VPN port, Seed lifecycle, Stalled torrents\) is cannot evaluate\. Step 6 checks these rows again when qBittorrent runs again\. Cannot evaluate stays only if qBittorrent does not come back/)
})

test('every backticked field in a Stack health row is read in Step 1 or Step 3 (no verdict on an unread input)', () => {
  const VALUES = new Set(['connected', 'firewalled', 'disconnected'])
  const reads = section('Step 1') + section('Step 3')
  let seen = 0
  for (const [name, r] of Object.entries(stackHealthRows())) {
    for (const cell of [r.pass, r.fault, r.cannot]) {
      for (const m of cell.matchAll(/`([A-Za-z][A-Za-z_]*)`/g)) {
        if (VALUES.has(m[1])) continue
        seen++
        assert.ok(reads.includes(`\`${m[1]}\``), `${name} uses \`${m[1]}\`, which Step 1 and Step 3 never read`)
      }
    }
  }
  assert.ok(seen >= 20, `only ${seen} fields found; the scan is not seeing the table`)
  for (const f of ['wan_ip', 'NetworkMode']) assert.ok(section('Step 1').includes(`\`${f}\``), `Step 1 does not read \`${f}\``)
  assert.match(section('Step 1'), /Read the exit IP in each IP family that counts/)
})

test('VPN leak row: an absent exit_ip is not a leak, and what the pass does not prove includes the kill switch', () => {
  const r = stackHealthRows()['VPN leak']
  assert.match(r.pass, /^The route is not a Leak, and no IP family that counts is unknown, as Step 1 defines them\./)
  assert.match(flat(section('Step 1')), /Safe is stricter than no Leak: unknown and no route are not a Leak, but only Safe lets a dependent start/)
  assert.match(r.pass, /Does not prove: that no leak occurred before, that DNS does not leak, that the kill switch holds when the tunnel drops, or anything about an IP family that does not count/)
  assert.match(r.fault, /The route is a Leak\. The early write applies the standing stop rule/)
  assert.match(r.cannot, /`NetworkMode` points at a container that no longer exists/)
})

test('VPN tunnel row: Docker healthy proves nothing; the repeated server failure after the ladder recommends a region change', () => {
  const r = stackHealthRows()['VPN tunnel']
  assert.match(r.pass, /^The Gluetun-side check and the qBittorrent-side check in "Stack fixes" pass \(the second reads from inside qBittorrent\), and `current_network_interface` is the tunnel interface/)
  assert.match(r.fault, /^A check is a fault, or `current_network_interface` is not the tunnel interface/)
  assert.match(r.cannot, /^A value cannot be read, or a check is cannot evaluate, and no condition is a fault/)
  assert.match(r.pass, /Docker "healthy" proves nothing/)
  assert.match(r.fault, /If the VPN ladder in "Stack fixes" fails, and the ladder shows the same failure in the Gluetun log for each server tried, recommend a region change under "Needs your decision"/)
})

test('VPN port row: forwarded = listen and connected; firewalled is a fault; dht_nodes stays in the client-fault rule', () => {
  const r = stackHealthRows()['VPN port']
  assert.match(r.pass, /`forwarded_port` equals `listen_port`, and `connection_status` is `connected`/)
  assert.match(r.fault, /`firewalled`/)
  assert.doesNotMatch(Object.values(r).join(' '), /dht_nodes/)
  assert.match(clientFaultRule(), /`dht_nodes` is 0/)
  assert.match(flat(stackHealth()), /If memory records no port forwarding, leave out the VPN port row, and give the reason/)
})

test('Seed lifecycle row judges the outcome only: past the effective limit (1 day past a time limit, or at a ratio limit)', () => {
  const r = stackHealthRows()['Seed lifecycle']
  assert.match(r.pass, /no imported, complete torrent is past its effective limit under the seed-limit rules in "Stack fixes"/)
  assert.match(r.pass, /The effective limit is the limit of the torrent \(`seeding_time_limit`, `ratio_limit`\), else the global one/)
  assert.match(r.fault, /more than 1 day past its effective time limit \(by `seeding_time`\), or its `ratio` is at least its effective ratio limit/)
  assert.doesNotMatch(r.pass, /\bran\b|cleanup|cleaner/i)
  assert.match(r.fault, /If no seed limit is set, report it as a decision for the user/)
})

test('Stalled torrents row applies only with no queue cleaner, and needs a recorded age limit', () => {
  const r = stackHealthRows()['Stalled torrents']
  assert.match(r.fault, /recorded age limit/)
  assert.match(r.fault, /If no age limit is on record, report the torrent/)
  assert.match(flat(stackHealth()), /If memory records a queue cleaner, leave out the Stalled torrents row, with the reason "covered by Helper jobs"/)
  const stalled = queueFix('Stalled.')
  assert.match(stalled, /Apply the client-fault rule/)
  assert.match(stalled, /Stalled torrents row of "Stack health" is a fault for the incomplete torrent \(`progress` < 1\), remove and block it \(`queue-removal`\)/)
})

test('Usenet first row: untagged default profile only, bypass fields printed, and what it does not prove', () => {
  const r = stackHealthRows()['Usenet first']
  assert.match(r.pass, /In the untagged default delay profile, `preferredProtocol` is usenet and `torrentDelay` is more than 0/)
  assert.match(r.pass, /`autoRedownloadFailed` is on/)
  assert.match(r.pass, /The row prints `bypassIfHighestQuality` and the custom-format-score bypass/)
  assert.match(r.pass, /Does not prove: that a release that meets a bypass condition waits for usenet/)
  assert.match(flat(stackHealth()), /A Usenet first fault is a fault in "Stack health", and it goes under "Needs your decision" with the recommended value, unless memory records the target value\. List the tagged delay profiles as information only/)
})

test('Usenet servers row is written out in full', () => {
  const r = stackHealthRows()['Usenet servers']
  assert.match(r.pass, /No active server \(`serveractive`\) has a `servererror`, and no warning `text` names a server/)
  assert.match(r.fault, /Classify it under "Classify a service failure"/)
  assert.match(r.cannot, /The status read fails/)
})

test('Indexers and Subtitle providers: a pass is every failure classed as Limit; a fault is any other class', () => {
  const rows = stackHealthRows()
  for (const name of ['Indexers', 'Subtitle providers']) {
    assert.match(rows[name].pass, /classifies as Limit, with its reset time/, `${name} Pass`)
    assert.match(rows[name].fault, /^A failure classifies as Outage, Account, Local, or Unknown\.$/, `${name} Fault`)
  }
})

test('Helper jobs row: "ran" means within 2 times the recorded interval; no interval is cannot evaluate; no search job goes to the user', () => {
  const r = stackHealthRows()['Helper jobs']
  assert.match(r.pass, /each ran within 2 times their recorded interval/)
  assert.match(r.cannot, /no interval is on record for a helper/)
  assert.match(r.fault, /If no scheduled search job is on record, or it failed its last cycle, the item goes under "Needs your decision"/)
})

test('Step 3 reads the stack inputs, prints only filtered Gluetun log lines, and never prints a notification URL', () => {
  const s3 = flat(section('Step 3'))
  assert.match(s3, /Print only the lines that match error, warning, retry, or port-forward patterns, and never the settings block/)
  assert.match(s3, /The compose file, the `\.env` file, and a full `docker inspect` hold the VPN login/)
  assert.match(s3, /Print only the name and the kind of each one, and if it points at the remux-on-import tool\. Never print the URL or the fields/)
  assert.match(s3, /The count of monitored, released items with no file: the total count of `wanted\/missing`, and no item list/)
  for (const f of ['`tunnel_up`', '`forwarded_port`', '`current_network_interface`', '`listen_port`', '`max_seeding_time`', '`max_ratio`',
    '`seeding_time`', '`downloadFailed`', '`autoRedownloadFailed`', '`ExitCode`', '`RestartCount`']) {
    assert.ok(s3.includes(f), `Step 3 does not read ${f}`)
  }
})

test('failure classes: the evidence for each, Unknown is a fault, an outage moves up after 2 audits, and apikey values are removed', () => {
  const c = flat(subsection(section('Step 4'), 'Classify a service failure'))
  assert.match(c, /\*\*Limit:\*\* the message of the app says that a query or grab limit was reached, or that a provider is throttled, with a reset time\. This is no fault/)
  assert.match(c, /\*\*Account:\*\* the message names a login, an API key, an account, or a subscription, or the HTTP status is 401\. It goes first in "Needs your decision"/)
  assert.match(c, /\*\*Outage:\*\* timeouts, 5xx errors, DNS errors, or a bare 403 on one service while the others work/)
  assert.match(c, /If it persists across 2 audits, put it under "Needs your decision"/)
  assert.match(c, /\*\*Local:\*\* every service fails at once/)
  assert.match(c, /\*\*Unknown:\*\* any other failure\. It is a fault\. Report it with the exact error, under the redaction rule in Step 1/)
  // The redaction rule moved to Step 1, so that it covers every printed error.
  assert.doesNotMatch(c, /`apikey=`/)
  const s1 = flat(section('Step 1'))
  assert.match(s1, /Before you print an error text, in any step, remove each key, each `apikey=` value, and each query string from it\. This rule covers every printed error, the webhook test failure included/)
  assert.match(stackFix('Webhook restore.'), /report it under the redaction rule in Step 1/)
})

test('client-fault rule: the stack fixes come first, in front of the unchanged hold phrases', () => {
  const rule = clientFaultRule()
  const fix = rule.toLowerCase().indexOf('fix the client through the stack fixes first')
  assert.ok(fix >= 0, 'the rule does not send the client to the stack fixes first')
  assert.ok(fix < rule.indexOf('report the client fault and do not remove or blocklist these torrents while it holds'), 'the stack-fix phrase is not in front of the torrent hold')
  assert.ok(fix < rule.indexOf('report it, and do not remove or blocklist failed SABnzbd jobs while it holds'), 'the stack-fix phrase is not in front of the SABnzbd hold')
})

test('hard limits: VPN provider, kill switch, and region changes go to the user', () => {
  const vpn = hardLimit('VPN provider, region, and kill switch.')
  assert.match(vpn, /A change of VPN provider/)
  assert.match(vpn, /Any change that turns off the firewall or the kill switch of Gluetun/)
  assert.match(vpn, /A change of VPN region/)
  assert.match(stackFix('Port or encryption-preset probe.'), /A candidate never changes the region/)
})

test('restart and start exceptions are one closed list of five, all in "Stack fixes"', () => {
  const raw = rawBullet(hardLimits(), 'Restart any container.')
  const b = flat(raw)
  assert.match(b, /Also start no stopped container/)
  assert.match(b, /The exceptions are all in "Stack fixes", and this is the full list/)
  const items = raw.match(/^\s+- .+$/gm) ?? []
  assert.equal(items.length, 5, `the restart and start list has ${items.length} items, not 5`)
  // Updated: the ladder now recreates Gluetun (no `docker restart`), and the list covers each Gluetun dependent.
  for (const re of [/The Gluetun recreate in the VPN ladder and in the port or preset probe: one `up` with each dependent that is not stopped on purpose, as ladder step 4 says/, /The "Start a Gluetun dependent safely" procedure \(start, restart, or recreate of a dependent\), called from the VPN ladder, the probe, the Leak fix, or the marker fix/,
    /One starvation restart of each app in a run, through the app's own API/, /The start of a dependent that has an open marker \(`qbittorrent-stopped-by-audit` or `sabnzbd-stopped-by-audit`\), only through the "Start a Gluetun dependent safely" procedure/,
    /The start of Gluetun inside the VPN ladder, only when its `ExitCode` is not 0, 137, or 143/]) assert.match(b, re)
  assert.match(stackFix('Report only.'), /Start no stopped container other than the starts that "Restart any container" lists/)
})

test('the ExitCode exception: Gluetun starts only after a crash, never after a stop or an out-of-memory kill', () => {
  const ladder = stackFix('VPN ladder.')
  // Updated: a crashed Gluetun starts in the one `up` of step 4 with its dependents, never by `docker start`.
  assert.match(ladder, /If Gluetun is stopped, read its `ExitCode` \(`docker inspect --format '\{\{\.State\.ExitCode\}\}'`\)\. If the code is not 0, 137, or 143, Gluetun crashed: do not start it here\. Skip step 3, record cannot evaluate for the server-list refresh, and go straight to step 4\. Its one `up` starts Gluetun together with each dependent that is not stopped on purpose/)
  assert.match(ladder, /For these three codes, do not start Gluetun\. Put it under "Needs your decision", and end the ladder here\. Keep qBittorrent stopped and the marker open\. No later step starts or restarts that Gluetun/)
  assert.ok(section('Step 3').includes('`ExitCode`'), 'Step 3 does not read `ExitCode`')
})

// Updated: step 4 recreates Gluetun with its dependents in one `up` instead of `docker restart`,
// and step 6 reattaches each dependent that has an open marker.
test('VPN ladder: qBittorrent stops first, then refresh in the running container, recreate, the Gluetun-side check, a gated reattach, and the leak check', () => {
  const raw = rawBullet(stackFixes(), 'VPN ladder.')
  inOrder(raw, ['stop qBittorrent (`docker stop`)', 'refresh the server list with the updater inside the running Gluetun container (`docker exec`)',
    'Recreate Gluetun in one `up`', 'Wait for the tunnel', 'Then do the Gluetun-side check', 'Only if step 5 passed, reattach each dependent that has an open marker: run "Start a Gluetun dependent safely"', 'Judge the result'], 'the VPN ladder')
  const b = flat(raw)
  assert.match(b, /Never `docker run` an image/)
  assert.match(b, /If memory records no refresh command, skip this step, and record cannot evaluate for it/)
  // The ladder no longer picks a qBittorrent start of its own: the procedure owns it.
  assert.doesNotMatch(b, /kept its container ID|on qBittorrent|<qbittorrent service>/)
  assert.match(b, /If the ladder fails, each dependent with an open marker stays stopped, or step c of "Start a Gluetun dependent safely" stopped it again \(`docker stop`\), and the marker stays open: report it/)
  // Updated: a running dependent on a gone or other container also runs steps 2 to 4, so step 4 reattaches it.
  assert.match(b, /Steps 2 to 4 run only while the Gluetun-side check still fails, or while a running dependent's `NetworkMode` is not `container:<current Gluetun ID>`, or while a running dependent is stranded\. Once the ladder starts, steps 5 to 7 always run, in order, unless step 2 ends the ladder/)
  assert.match(b, /The ladder fails only when step 5 fails, or when step c of the procedure finds a fault\. It never fails on `current_network_interface` alone\. If step c is cannot evaluate, the ladder does not fail: the outcome is "stopped again"/)
  const checks = flat(stackFixes())
  assert.match(checks, /\*\*The Gluetun-side check:\*\* `tunnel_up` is true, and fresh reads inside Gluetun meet Safe in each IP family that counts\. The `NetworkMode` part of Safe and of Unproven does not apply\. If Gluetun is stopped, or `tunnel_up` is false, the check is a fault, even when a read is unknown\. It can run while qBittorrent is stopped/)
  assert.match(checks, /\*\*The qBittorrent-side check:\*\* a fresh `NetworkMode` read and fresh reads inside qBittorrent, in each IP family that counts, show that the route of qBittorrent is Safe/)
})

test('the leak case starts the ladder; the Leak and marker bullets start qBittorrent only through the procedure, after the Gluetun-side check', () => {
  assert.match(flat(stackFix('VPN ladder.')), /Use it when the VPN leak row is a fault, the VPN tunnel row is a fault \(except "Interface only"\), or Gluetun is stopped/)
  assert.match(stackFix('Leak.'), /The VPN leak fault starts the VPN ladder\. The dependent starts again only through "Start a Gluetun dependent safely", from ladder step 6/)
  const marker = stackFix('qBittorrent stopped by an earlier audit.')
  assert.match(marker, /do the Gluetun-side check\. If it passes, run "Start a Gluetun dependent safely"/)
  for (const t of ['Leak.', 'qBittorrent stopped by an earlier audit.']) {
    const b = stackFix(t)
    assert.doesNotMatch(b, /the tunnel check/, `${t} still needs the tunnel check, which reads the stopped qBittorrent`)
    // A caller states none of the procedure's steps.
    assert.doesNotMatch(b, /docker (start|restart)|up -d|read `current_network_interface`/, `${t} repeats a step of the procedure`)
  }
})

test('port or preset probe: after the ladder fails, listed candidates only, a single-line edit, read-back, and restore on failure', () => {
  const raw = rawBullet(stackFixes(), 'Port or encryption-preset probe.')
  const b = flat(raw)
  assert.match(b, /This is the only compose or `\.env` edit of this skill/)
  assert.match(b, /The VPN ladder ran steps 2 to 4 in this run, and the Gluetun-side check in step 5 was still a fault\. Cannot evaluate never starts the probe\. Never probe when the ladder ended at step 2 or failed only at the qBittorrent-side check/)
  assert.match(b, /Memory or the vault lists candidate values for the key\. Try at most 2 candidates in a run\. If no candidates are listed, report it, and make no probe/)
  assert.match(b, /The candidate stays inside the same provider/)
  assert.match(b, /Its name does not match `PASS`, `SECRET`, `TOKEN`, `KEY`, `AUTH`, or `CREDENTIAL`, in any case/)
  assert.match(b, /The key matches exactly one line in the file\. Count with `grep -c`: it prints only the count, never the line/)
  assert.match(b, /Change only the value on that one line\. Never read out or print the credentials\. Make no copy of the file/)
  assert.match(b, /the match count is still 1, and that the line count of the file did not change/)
  assert.match(b, /Read that one key back from the running Gluetun container by its name\. The Gluetun-side check counts only after the new value shows/)
  assert.match(b, /If the Gluetun-side check passes, the candidate succeeded: keep it, try no more candidates, and do not write the original value back\. Record in the run folder that the probe ended with a passing candidate\. Then, because the check passed, reattach each dependent that has an open marker: run "Start a Gluetun dependent safely" for each one\. Report its outcome \("started", "stopped again", or "not started"\) separately, as ladder step 7 does/)
  assert.match(b, /When this run has no candidate left to try \(every listed candidate was tried, or 2 were tried in this run\), and each one failed the Gluetun-side check, write the original value back\. Then recreate Gluetun the same way, keep the marker open, record in the run folder that the probe ended with no passing candidate, and report it/)
  assert.match(b, /Record the original value in the run folder and in memory before step 2 writes the edit, and in the report at the end/)
  inOrder(raw, ['Keep qBittorrent stopped', 'Change only the value', 'match count is still 1', '--pull never <gluetun service>', 'Read that one key back',
    'Wait for the tunnel as ladder step 5 says', 'Then do the Gluetun-side check', 'reattach each dependent that has an open marker: run "Start a Gluetun dependent safely"', 'When this run has no candidate left to try', 'Record the original value'], 'the probe steps')
})

// Updated: a Gluetun recreate now names its dependents in the same `up` and never uses --no-deps
// (compose cannot create a dependent of a recreated Gluetun otherwise). The procedure's
// stopped recreate of one dependent also names Gluetun now, with no --no-deps: on Compose
// 2.20.1 the --no-deps form left NetworkMode as `service:<gluetun>`, and the dependent
// could not start. It never leaves the dependent running.
test('every recreate uses --pull never; a Gluetun recreate names its dependents with no --no-deps; the skill pulls no image; each compose edit is recorded in memory', () => {
  const ups = [...skill.matchAll(/up (?:-d|--no-start)([^`\n]*)/g)].map((m) => m[1])
  // Three recreates exist: one dependent (stopped, inside the procedure), and Gluetun in the ladder and in the probe.
  assert.equal(ups.length, 3, `${ups.length} recreate commands found, not 3`)
  for (const u of ups) assert.match(u, /--pull never </, `a recreate does not use --pull never:${u}`)
  // No recreate of a single dependent can leave it running: the only form is `up --no-start`.
  const dep = [...skill.matchAll(/up (-d|--no-start)[^`\n]*<(?:qbittorrent|sabnzbd|dependent) service>/g)].map((m) => m[1])
  assert.deepEqual(dep, ['--no-start'])
  assert.match(skill, /If compose cannot recreate it stopped, do not recreate it: keep the dependent stopped, keep the marker open/)
  // The stopped recreate names Gluetun, recreates only the one dependent, and never uses --no-deps.
  const stoppedUps = [...skill.matchAll(/up --no-start([^`\n]*)/g)].map((m) => m[1])
  assert.deepEqual(stoppedUps, [' --pull never <gluetun service> <dependent service>'])
  const gluetun = [...skill.matchAll(/up -d([^`\n]*)/g)].map((m) => m[1]).filter((u) => u.includes('<gluetun service>'))
  assert.equal(gluetun.length, 2, `${gluetun.length} Gluetun recreates found, not 2 (ladder and probe)`)
  for (const u of gluetun) {
    assert.doesNotMatch(u, /--no-deps/, `a Gluetun recreate uses --no-deps:${u}`)
    assert.match(u, /<gluetun service> <each such dependent service>$/, `a Gluetun recreate does not name its dependents in the same up:${u}`)
  }
  assert.doesNotMatch(skill, /docker pull|--pull (always|missing)/)
  const out = hardLimit('Outside the stack, and host-level changes.')
  assert.match(out, /Image updates belong to update-homelab: this skill pulls no image and changes no image tag\. Its only compose edit is the VPN port or preset under "Stack fixes"/)
  assert.match(out, /Each container recreate in this skill uses `--pull never`\. A Gluetun recreate never uses `--no-deps`: it names Gluetun and each dependent that is not stopped on purpose in one `up`/)
  assert.match(out, /Record each compose or `\.env` edit in memory, so that the next update-homelab baseline knows about it/)
  assert.match(section('Step 7'), /each compose or `\.env` edit with its old value/)
})

test('port mismatch: only after the Gluetun-side and qBittorrent-side checks pass, the recorded mechanism first, and one "Left as is" line', () => {
  const b = stackFix('Port mismatch.')
  assert.match(b, /Do this only after the Gluetun-side check and the qBittorrent-side check pass/)
  assert.match(b, /If memory records a port-forward mechanism, report its failure first/)
  assert.match(b, /only when no mechanism exists, or when it failed\. Record the old value\. Read `connection_status` again after the write/)
  assert.match(b, /add one "Left as is" line that recommends the port-forward up-command of Gluetun\. Do not repeat it as a decision item in each run/)
})

test('seed lifecycle fix: `seed-expired`, the library-file confirmation, both removal paths, and the report reason', () => {
  const b = stackFix('Seed lifecycle.')
  assert.match(b, /Remove each imported, complete torrent that is past its effective limit under these seed-limit rules \(`seed-expired`\)/)
  assert.match(b, /First make sure that every video file of the torrent is safe/)
  assert.match(b, /Each video file has an import record with the download ID of the torrent/)
  assert.match(b, /Each video file has a library copy at the imported path, outside the save path of the torrent/)
  assert.match(b, /The size of each copy is the same\. If the remux-on-import tool changed the file after the import, the ffprobe duration agrees within 1 s instead/)
  assert.match(b, /If a video file of the torrent has no proven copy, skip the torrent and report it/)
  assert.match(b, /If another torrent in qBittorrent has the same content path \(cross-seed\), skip the torrent and report it/)
  assert.ok(section('Step 3').includes('`content_path`'), 'Step 3 does not read `content_path`')
  assert.match(b, /With a queue row, remove the torrent through the Sonarr or Radarr queue \(`removeFromClient=true`, `blocklist=false`\)/)
  assert.match(b, /With no queue row, use qBittorrent `torrents\/delete` with `deleteFiles=true`/)
  assert.match(b, /The report says "the cleanup failed" or "the cleanup does not cover this torrent"/)
  assert.match(b, /If no seed limit is set, report it as a decision for the user/)
  assert.match(flat(queueFixes()), /"Seed lifecycle" in "Stack fixes" removes such a torrent only after its seed limit/)
})

test('usenet first fix: recorded-only write-back, untagged default profile only, and the answer becomes the recorded value', () => {
  const b = stackFix('Usenet first.')
  assert.match(b, /Check only the untagged default delay profile/)
  assert.match(b, /If memory records the target value, write it back\. Give the old and the new value in the report/)
  assert.match(b, /If memory records no value, put the fault under "Needs your decision" with the recommended value/)
  assert.match(b, /The answer of the user becomes the recorded value: record it in memory/)
  assert.match(section('Step 7'), /each answer that becomes a recorded value/)
})

test('starvation: one restart per app per run through the app API; item-scoped searches only, one at a time', () => {
  const b = stackFix('Starvation.')
  assert.match(b, /Restart each app at most one time in a run, through its own `system\/restart` API, not through Docker/)
  assert.match(b, /queue again only item-scoped searches, with explicit episode or movie IDs/)
  assert.match(b, /Queue them one at a time, each after the last one finishes/)
  assert.match(b, /Never queue a backlog-wide missing or cutoff search again: the scheduled search job owns those/)
  assert.match(b, /If starvation comes back in the same run, report it, and name the class of the indexers behind the slow searches/)
})

test('webhook restore: a recorded config with no key, a live tool, a test call, and the rollback of a failed create', () => {
  const b = stackFix('Webhook restore.')
  assert.match(b, /restore it only when all of these are true: - Memory records its config\. - The recorded config holds no key and no secret URL\. - The container of the tool runs and answers\./)
  assert.match(b, /Read the key live from the source app, under "Money and credentials"/)
  assert.match(b, /After the create, call the notification test endpoint of the app\. If the test fails, delete the notification that this run created, and report it/)
  assert.match(flat(section('Step 1')), /The recorded config holds no key and no secret URL/)
})

test('missing items: a read-only count, no sweep, and "Needs your decision" when no scheduled search job runs', () => {
  const b = stackFix('Scheduled search job.')
  assert.match(b, /If no scheduled search job is on record, or it failed its last cycle, put it under "Needs your decision", with a recommendation to set one up/)
  assert.match(b, /Give the count of monitored, released items with no file/)
  assert.match(b, /Never start a missing-items search instead/)
  assert.match(stackFix('Report only.'), /Never rerun a failed helper job/)
  assert.match(flat(section('Step 7')), /Give the count of monitored, released items with no file/)
})

test('Step 6: stack checks again; a stopped dependent starts only through the "Start a Gluetun dependent safely" procedure', () => {
  const s6 = flat(section('Step 6'))
  assert.match(s6, /After the stack fixes, do each Stack health check again that was a fault, and check again each setting that you changed\. A stopped dependent starts only through "Start a Gluetun dependent safely" in "Stack fixes"/)
  assert.match(s6, /After the early write, do the checks of the rows that read qBittorrent again when qBittorrent runs again/)
})

test('Step 7: a Stack health list first, one line per check, and the stop and leak lines before the result', () => {
  const s7 = flat(section('Step 7'))
  assert.match(s7, /Then give four short lists/)
  assert.match(s7, /\*\*Stack health:\*\* one line per check, with its result: pass, fault and the action, or cannot evaluate and the reason/)
  inOrder(s7, ['A dependent (qBittorrent or SABnzbd) is still stopped by the audit', 'The leak check gave cannot evaluate', 'Then give the result in one sentence', '**Stack health:**', '**Fixed:**'], 'Step 7')
  assert.match(s7, /Account failures go first/)
})

test('pitfalls: Gluetun healthy with no tunnel, an offline qBittorrent is not a leak, the hidden indexer cause, restart vs recreate', () => {
  const p = flat(section('Known pitfalls'))
  assert.match(p, /Gluetun can show "healthy" in Docker when the tunnel is down/)
  assert.match(p, /attached to a Gluetun container that no longer exists is offline\. That is not a leak/)
  assert.match(p, /"Indexer unavailable due to failures" hides the cause\. A local query cap gives the same message as an outage/)
  assert.match(p, /`docker restart` does not apply a change in the compose file or the `\.env` file/)
})

test('the skill names no ruling ID (the rules stand on their own text)', () => {
  assert.doesNotMatch(skill, /\b[BPM]\d{1,2}\b/)
})

// --- Tester additions: cross-rule invariants of the stack fixes ---------------
//
// The tests above pin each rule's wording. These check that the rules agree
// with each other: every restart or start sits in a bullet the closed list
// covers, no Step 5 write leaks into Steps 1-4, and each VPN path ends in a
// state the skill's own limits allow. A failure names the rule pair that
// conflicts; it does not prescribe the wording of the fix.

const RESTART_CMD = /docker (start|restart)\b|\bup -d\b|system\/restart/g

test('every restart, start, or recreate command in Step 5 is in a Stack fixes bullet that the closed restart list covers', () => {
  const allowed = ['Start a Gluetun dependent safely.', 'qBittorrent stopped by an earlier audit.', 'VPN ladder.', 'Port or encryption-preset probe.', 'Starvation.']
  let seen = 0
  for (const b of bullets(stackFixes())) {
    const hits = b.match(RESTART_CMD) ?? []
    if (!hits.length) continue
    seen += hits.length
    assert.ok(allowed.some((t) => b.startsWith(`**${t}`)), `a Stack fixes bullet restarts or starts outside the closed list: ${b.slice(0, 80)} (${hits.join(', ')})`)
  }
  assert.ok(seen >= 5, `only ${seen} restart or start commands found in Stack fixes; the scan is not seeing them`)
  const s5 = section('Step 5')
  for (const t of ['Queue fixes', 'The client-fault rule', 'Library fixes', 'Housekeeping']) {
    assert.deepEqual(subsection(s5, t).match(RESTART_CMD) ?? [], [], `${t} restarts or starts a container`)
  }
  for (const s of ['Step 6', 'Step 7']) assert.deepEqual(section(s).match(RESTART_CMD) ?? [], [], `${s} restarts or starts a container`)
})

test('Steps 1-4 hold no Step 5 write: no app restart, torrent delete, preference write, recreate, or server-list refresh', () => {
  const early = earlySteps()
  assert.deepEqual(early.match(/system\/restart|torrents\/delete|deleteFiles|setPreferences|\bup -d\b|docker (start|restart|run)\b|Refresh the server list/g) ?? [], [])
})

// DEFECT PROOF. The early write stops qBittorrent on a leak. The Stack health
// rules then make the VPN tunnel row "cannot evaluate", and the VPN ladder
// runs only on a VPN tunnel fault or a stopped Gluetun. So on the main leak
// case (tunnel down, exit_ip = wan_ip) no repair path is triggered, while the
// Leak bullet assumes that "the VPN ladder runs". Any fix must connect the
// leak fault (or the early write) to the ladder, in either bullet.
test('a VPN leak (the early write) leads into the VPN ladder, not only a VPN tunnel fault', () => {
  const ladderTrigger = flat(stackFix('VPN ladder.')).split(/ 1\. /)[0]
  const leak = flat(stackFix('Leak.'))
  const linked = /leak|early write/i.test(ladderTrigger) || /\b(run|do|start|use) the VPN ladder\b/i.test(leak)
  assert.ok(linked, `the ladder trigger is only: "${ladderTrigger}"; the Leak bullet never starts the ladder`)
})

// DEFECT PROOF. Ladder step 2 says: for ExitCode 0, 137, or 143, do not start
// Gluetun. But the ladder goes on while the check still fails, and step 4 is
// `docker restart`, which starts a stopped container. So a user-stopped
// Gluetun is started anyway, against "Also start no stopped container".
test('VPN ladder: after the do-not-start branch (ExitCode 0, 137, 143), no later step starts Gluetun', () => {
  const raw = rawBullet(stackFixes(), 'VPN ladder.')
  const step2 = flat(raw.slice(raw.search(/^\s+2\. /m), raw.search(/^\s+3\. /m)))
  assert.match(step2, /do not start Gluetun/)
  const ends = /\b(stop|end|leave|skip|exit)\b[^.]*\b(ladder|the rest|steps 3)|do not (go on|continue)|stop here/i
  assert.match(step2, ends, `step 2 does not end the ladder, so step 4 (\`docker restart\`) starts the stopped Gluetun: "${step2}"`)
})

// DEFECT PROOF. Ladder step 6 and probe step 6 start qBittorrent (reattach)
// before the leak check from its side (step 7 / step 6). If that check fails,
// the text says "leave qBittorrent stopped", but qBittorrent is running at
// that point. The failure branch must stop it again.
test('VPN ladder and probe: a failed leak check after the reattach stops qBittorrent again', () => {
  // One sentence each: on flattened text, [^\n]* ran to the end of the bullet, so a
  // "stop qBittorrent" in any later sentence satisfied the probe's failure branch.
  // Retargeted in round 4: the probe judges a candidate only on the Gluetun-side check,
  // and reattaches only after that check passed, so its failure branch runs before any
  // reattach. It must say that qBittorrent stays stopped; the procedure's own "stopped
  // again" outcome covers a failed check after the reattach.
  for (const [title, failRe, stopRe] of [['VPN ladder.', /If the ladder fails,[^.]*\./, /\bstop qBittorrent\b|docker stop/i],
    ['Port or encryption-preset probe.', /If the Gluetun-side check fails,[^.]*\./, /qBittorrent stays stopped, because the procedure runs only after a pass/]]) {
    const b = flat(rawBullet(stackFixes(), title))
    assert.ok(b.indexOf('reattach each dependent that has an open marker') >= 0, `${title} does not reattach the stopped dependents`)
    const fail = b.match(failRe)
    assert.ok(fail, `${title} has no failure branch`)
    assert.match(fail[0], stopRe, `${title}: the failure branch does not keep or stop qBittorrent: "${fail[0]}"`)
  }
  assert.match(stackFix('Start a Gluetun dependent safely.'), /If it does not pass \(a fault or cannot evaluate\), stop the dependent \(`docker stop`\) to undo this start, keep the marker open, write the time of this stop into it as its stop time, and report the result\. The outcome is "stopped again"/)
})

// DEFECT PROOF. qBittorrent reports `seeding_time` in seconds, while
// `seeding_time_limit` and `max_seeding_time` are minutes; -2 on a torrent
// means "use the global limit", and -1 means "no limit" (the global prefs give
// -1 when a limit is off). The skill states none of this. Read naively, every
// torrent is "past" a limit of -1, and a seconds-vs-minutes compare removes
// torrents 60 times too early, through `deleteFiles=true`.
test('Seed lifecycle states the qBittorrent units and the -1 / -2 sentinels before it compares a torrent with its limit', () => {
  const text = flat(stackHealthRows()['Seed lifecycle'].pass + ' ' + stackFix('Seed lifecycle.'))
  assert.match(text, /-1/, 'no rule says that -1 means no limit')
  assert.match(text, /-2/, 'no rule says that -2 means the global limit')
  assert.match(text, /minute/i, 'no rule gives the unit of the time limits (minutes)')
  assert.match(text, /second/i, 'no rule gives the unit of `seeding_time` (seconds)')
})

// DEFECT PROOF. `deleteFiles=true` removes every file of the torrent. The
// confirmation checks "the library file" (one). In a season pack where one
// episode failed import, that file's only copy is in the torrent, and the
// "only copy" hard limit is broken. Any fix must confirm each video file.
test('Seed lifecycle confirms a library copy for each video file of the torrent, not one file', () => {
  const b = stackFix('Seed lifecycle.')
  assert.match(b, /\b(each|every|all)\b[^.]*\b(video )?files?\b[^.]*\b(torrent|pack)\b|\bseason pack\b|\bmulti-file\b/i,
    `the confirmation names one library file only: "${b.slice(b.indexOf('First make sure'), b.indexOf('With a queue row'))}"`)
})

// DEFECT PROOF. The Stalled torrents row has no completeness condition. A
// complete torrent that seeds alone (`num_complete` 0) and is idle matches it,
// and the "Stalled." queue fix then removes and blocklists a good release.
// A "dead torrent that holds a download slot" is an incomplete one.
test('Stalled torrents row judges incomplete torrents only', () => {
  const r = stackHealthRows()['Stalled torrents']
  for (const [col, v] of [['Pass', r.pass], ['Fault', r.fault]]) {
    assert.match(v, /incomplete|not complete|downloading|`progress`|progress (is )?(below|under|less than)/i, `the ${col} cell can match a complete, seeding torrent: "${v}"`)
  }
})

// Formerly PROPOSED CONTRACT todos; the rework made them rules.
test('every `docker inspect` reads named fields only (`--format`); a plain inspect is never run (a full inspect holds the VPN login)', () => {
  assert.match(flat(section('Step 1')), /Read container values only by name, with `docker inspect --format`\. Never run a plain `docker inspect`: a full inspect holds the VPN login/)
  const uses = [...skill.matchAll(/`docker inspect([^`]*)`/g)].map((m) => m[1])
  assert.ok(uses.length >= 4, `only ${uses.length} docker inspect uses found`)
  // A bare `docker inspect` is allowed only where the text names it as the thing never to run.
  for (const m of skill.matchAll(/`docker inspect`/g)) {
    const around = skill.slice(Math.max(0, m.index - 40), m.index + 40)
    assert.match(around, /plain `docker inspect`|full `docker inspect`|full inspect/, `a bare \`docker inspect\` call: ...${around}...`)
  }
  // `docker inspect --format` alone names the rule; a call names exactly one field.
  for (const u of uses.filter((x) => x.trim() && x !== ' --format')) assert.match(u, /^ --format '\{\{\.[A-Za-z.]+\}\}'$/, `docker inspect without one named field:${u}`)
  assert.ok(uses.filter((x) => /\{\{/.test(x)).length >= 3, 'fewer than 3 named-field inspect calls')
  assert.match(stackFix('VPN ladder.'), /`docker inspect --format '\{\{\.State\.ExitCode\}\}'`/)
})

test('the port or preset probe tries the next listed candidate, and restores the original value only after the last one fails', () => {
  const b = flat(rawBullet(stackFixes(), 'Port or encryption-preset probe.'))
  assert.match(b, /If the Gluetun-side check fails, the candidate fails, and qBittorrent stays stopped, because the procedure runs only after a pass\. Try the next listed candidate with steps 2 to 7/)
  assert.ok(b.indexOf('Try the next listed candidate') < b.indexOf('When this run has no candidate left to try'), 'the restore comes before the next candidate')
  assert.match(b, /Judge each candidate only on the Gluetun-side check/)
})

test('an interface-only fault does not run the ladder and does not stop qBittorrent; it is a qBittorrent setting for the user', () => {
  const b = stackFix('Interface only.')
  assert.match(b, /Gluetun-side check and the qBittorrent-side check pass/)
  assert.match(b, /only false condition of the VPN tunnel row is `current_network_interface`/)
  assert.match(b, /do not use the VPN ladder, and do not stop qBittorrent/)
  assert.match(b, /"Needs your decision" as a qBittorrent setting/)
  assert.match(flat(stackFix('VPN ladder.')), /\(except "Interface only"\)/)
})

test('no IP is printed: the report and the stack fixes give only "equal" or "different", and the marker holds no IP', () => {
  assert.match(flat(section('Step 7')), /For `wan_ip` and each exit IP, the report gives only the family result, under the IP rule in Step 1\. It never prints an IP or a part of one/)
  assert.match(flat(section('Step 1')), /Give only the family result \(equal, different, no route, or unknown\) for each IP compare\. Never print an IP or a part of one\. This IP rule covers the `wan_ip` and exit IP reads of the leak check, Step 5, and the report/)
  assert.match(flat(stackFixes()), /Both checks obey the IP rule in Step 1/)
  assert.match(flat(earlyWrite()), /with the time and the trigger, but never an IP/)
})

test('edge cases: a stopped non-Gluetun NetworkMode target, rotation keeps an open marker, and a stop lasts only until a restart', () => {
  assert.match(flat(section('Step 1')), /of a container that no longer exists, or of a stopped container that is not Gluetun, the dependent is offline\. That is not a Leak, and the result is cannot evaluate/)
  assert.match(stackHealthRows()['VPN leak'].cannot, /or at a stopped container that is not Gluetun/)
  // The gone or stopped target takes the normal ladder; the procedure fixes NetworkMode.
  assert.doesNotMatch(flat(stackFixes()), /then steps 5 to 7/)
  const rot = bullets(subsection(section('Step 5'), 'Housekeeping')).find((b) => b.startsWith('**Run folders.**'))
  assert.match(rot, /Never delete a run folder that holds an open `qbittorrent-stopped-by-audit` or `sabnzbd-stopped-by-audit` marker/)
  assert.match(flat(section('Step 7')), /If the restart policy of the container is not `no` or `unless-stopped`, say that a `docker stop` can last only until Docker or the host restarts/)
})

test('seed-limit rules: units, the -2 and -1 values, the enabled flags, the ratio rule, and recorded versus live limits', () => {
  const b = stackFix('Seed lifecycle.')
  assert.match(b, /`seeding_time` is in seconds, and `seeding_time_limit` and `max_seeding_time` are in minutes\. Convert before you compare/)
  assert.match(b, /On a torrent, -2 means "use the global limit", and -1 means "no limit"\. A -1 torrent is never seed-expired/)
  assert.match(b, /A global limit counts only when `max_seeding_time_enabled` or `max_ratio_enabled` is on/)
  assert.match(b, /The ratio rule is `ratio >= limit`\. The "1 day past" grace applies only to the time limit/)
  assert.match(b, /If memory records a limit that is different from the live one, use the later of the two, and report the drift/)
})

// --- Tester additions, round 2 -------------------------------------------------

test('Searches and imports row: a 2 h search hold while the refresh command waits is starvation; unreadable commands are cannot evaluate', () => {
  const r = stackHealthRows()['Searches and imports']
  assert.match(r.pass, /No search command in Sonarr or Radarr runs for more than 2 h while the command that refreshes the monitored downloads waits/)
  assert.match(r.fault, /Search commands hold the command slots for more than 2 h, and the refresh command waits \(starvation\)/)
  assert.match(r.cannot, /The commands cannot be read/)
  // The fault feeds the one fix that may restart an app.
  assert.match(stackFix('Starvation.'), /at most one time in a run/)
  assert.ok(section('Step 3').includes('The commands, with their start times'), 'Step 3 does not read the commands and their start times')
})

test('Disk and containers row: RestartCount growth against the recorded count, free space above the pause limit and 10%, and no record is cannot evaluate', () => {
  const r = stackHealthRows()['Disk and containers']
  assert.match(r.pass, /its `RestartCount` did not grow since the count that the last audit recorded/)
  assert.match(r.pass, /more than the SABnzbd pause limit that memory records, and more than 10% of the volume/)
  assert.match(r.fault, /A container is stopped or restarts in a loop, or free space is less than one of the limits/)
  assert.match(r.cannot, /memory records no pause limit or restart counts/)
  // The baseline the row compares with must be written by each run, or the row stays cannot evaluate forever.
  assert.match(flat(section('Step 7')), /the restart count of each container/)
  assert.match(flat(section('Step 1')), /the restart count of each container at the last audit/)
  // Report only: the row never leads to a start.
  assert.match(stackFix('Report only.'), /a stopped container, a restart loop, or low disk: report it/)
})

// DEFECT PROOF. The early write fires when qBittorrent's `NetworkMode` is
// `host`, `bridge`, a named network, or another running container, while
// Gluetun itself is fine. Then the Gluetun-side check passes at once, ladder
// steps 2-4 are skipped, and step 6 reattaches qBittorrent: Gluetun "kept its
// container ID", so the text says `docker restart` on qBittorrent. A restart
// keeps the old `NetworkMode`, so qBittorrent comes back on the home network
// and resumes its torrents until step 7 catches the leak and stops it again.
// The Leak bullet ("Then start qBittorrent (ladder step 6)") takes the same
// path. Invariant (target state 4): qBittorrent is never started while its
// network namespace is not the current Gluetun. Any fix must make the start
// or reattach depend on qBittorrent's `NetworkMode` (for example: recreate it
// from compose, or send the misroute to the user and keep it stopped).
test('a misrouted qBittorrent (NetworkMode not the current Gluetun) is never started or restarted by the ladder or the Leak fix', () => {
  // Retargeted after the rework: the dead-target sentence is gone, and the start
  // logic moved into "Start a Gluetun dependent safely", which the ladder and the Leak fix call.
  const deadTarget = /If `NetworkMode` points at a container that no longer exists, or at a stopped container that is not Gluetun, do step 1, then steps 5 to 7\./
  const ladder = flat(rawBullet(stackFixes(), 'VPN ladder.'))
  const leak = stackFix('Leak.')
  const calls = /Start a Gluetun dependent safely/.test(ladder) && /Start a Gluetun dependent safely/.test(leak)
  const text = ladder.replace(deadTarget, '') + ' ' + leak + ' ' + (calls ? stackFix('Start a Gluetun dependent safely.') : '')
  assert.match(text, /NetworkMode|network[_ ]mode|current Gluetun ID|namespace of (the current )?Gluetun/i,
    'neither the ladder nor the Leak fix checks where qBittorrent is attached before it starts it; ' +
    'on the NetworkMode trigger, step 6 `docker restart`s qBittorrent onto the home network')
})

// DEFECT PROOF. The probe runs when "the full VPN ladder failed", and the
// ladder fails when step 5 (Gluetun-side) OR step 7 (qBittorrent-side) fails.
// Step 7 can fail while step 5 passes only when qBittorrent is not in the
// Gluetun namespace (the misroute above) or did not start: a Gluetun port or
// preset cannot cause it. Then the probe edits the compose or `.env` VPN value
// up to 2 times, and each candidate reattaches the misrouted qBittorrent
// again. Invariant: the only compose edit of the skill runs only for a fault
// that the edited value can cause.
test('the port or preset probe needs a Gluetun-side failure, not only a failed ladder', () => {
  const raw = rawBullet(stackFixes(), 'Port or encryption-preset probe.')
  const cut = raw.indexOf('Then do these steps')
  assert.ok(cut > 0, 'the probe has no "Then do these steps" line; update this test')
  const conditions = flat(raw.slice(0, cut))
  assert.match(conditions, /Gluetun-side check|step 5|tunnel_up|tunnel (does|did) not come up/i,
    `the probe conditions accept a ladder that failed only at step 7 (qBittorrent side): "${conditions.slice(0, 200)}"`)
})

// --- Round 3: one start procedure ---------------------------------------------
//
// Every start path calls "Start a Gluetun dependent safely", and only that bullet starts,
// restarts, or recreates qBittorrent. A pass proves only that the text says so.

const procedure = () => stackFix('Start a Gluetun dependent safely.')

test('only "Start a Gluetun dependent safely" starts, restarts, or recreates qBittorrent; it comes before the Leak bullet', () => {
  const titles = bullets(stackFixes()).map((b) => (b.match(/^\*\*([^*]+)\*\*/) ?? [])[1])
  assert.ok(titles.indexOf('Start a Gluetun dependent safely.') >= 0 && titles.indexOf('Start a Gluetun dependent safely.') < titles.indexOf('Leak.'), `order: ${titles.join(' | ')}`)
  // Updated: a crashed dependent returns through the ladder's Gluetun `up`; a dependent stopped on purpose only through the procedure.
  assert.match(procedure(), /It is the only text that can start, restart, or recreate qBittorrent, and the only text that can start a dependent that was stopped on purpose/)
  // Outside the procedure, no start, restart, or recreate names qBittorrent.
  let seen = 0
  for (const line of skill.split('\n')) {
    if (line.includes('**Start a Gluetun dependent safely.**') || /^\s+- \*\*[a-d]\.\*\*/.test(line)) continue
    for (const sentence of line.split(/(?<=\.) /)) {
      if (!/docker (start|restart)\b|\bup (-d|--no-start)\b/.test(sentence)) continue
      seen++
      assert.doesNotMatch(sentence, /qBittorrent|qbittorrent service/, `a start or recreate outside the procedure names qBittorrent: ${sentence.trim().slice(0, 120)}`)
    }
  }
  assert.ok(seen >= 3, `only ${seen} start or recreate sentences outside the procedure; the scan is not seeing them`)
})

// Updated: the procedure now names "the dependent" (qBittorrent or SABnzbd) where it named qBittorrent.
test('the procedure re-reads NetworkMode before any start, and keeps a misrouted dependent stopped', () => {
  const p = procedure()
  assert.match(p, /Run it only when the Gluetun-side check passed in this run, and an open marker of the dependent exists\. With no open marker, the dependent was stopped outside the audit: never start it/)
  const firstStart = p.indexOf('start the dependent with `docker start`')
  assert.ok(firstStart >= 0 && p.indexOf('`NetworkMode`') >= 0 && p.indexOf('`NetworkMode`') < firstStart, 'the procedure starts the dependent before it reads `NetworkMode`')
  assert.match(p, /If `NetworkMode` is `container:<current Gluetun ID>`, start the dependent/)
  // Updated: the stopped recreate is gated on an unchanged Gluetun config hash, and names Gluetun.
  // Updated in gate round 2: a dry run of the same `up` gates the stopped recreate (no config-hash compare).
  assert.match(p, /If not, first run the same recreate as a dry run/)
  assert.match(p, /If the dry run names no Recreate, Create, or Start for the Gluetun container, recreate the dependent stopped, in one `up` that names Gluetun/)
  assert.match(p, /Then read `NetworkMode` again\. If it is now `container:<current Gluetun ID>`, start the dependent/)
  assert.match(p, /If it is still not, keep the dependent stopped, keep the marker open, put it under "Needs your decision" as a compose routing fault/)
  assert.doesNotMatch(p, /This is the only result that stops qBittorrent again|docker restart/)
  assert.match(p, /It starts only a stopped dependent\. It has exactly three outcomes, and every caller handles all three: "started", "stopped again", and "not started"/)
  assert.match(p, /If it is wrong, do not stop qBittorrent\. Put it under "Needs your decision" as a qBittorrent setting/)
})

test('the dead-target short path is gone; the gone or stopped target takes the normal ladder', () => {
  assert.doesNotMatch(skill, /then steps 5 to 7/)
  assert.match(flat(section('Step 1')), /That is not a Leak, and the result is cannot evaluate\. Do not stop the dependent/)
})

test('the probe runs only after a Gluetun-side failure at ladder step 5, and records the original value before the edit', () => {
  const b = flat(rawBullet(stackFixes(), 'Port or encryption-preset probe.'))
  assert.match(b, /ran steps 2 to 4[^.]*step 5 was still a fault/)
  assert.match(b, /Never probe when the ladder ended at step 2 or failed only at the qBittorrent-side check/)
  assert.match(b, /original value in the run folder and in memory before step 2 writes the edit/)
})

test('marker lifecycle: the ladder never starts a qBittorrent the user stopped; a running qBittorrent with an open marker is checked and closed', () => {
  const ladder = flat(stackFix('VPN ladder.'))
  assert.match(ladder, /If qBittorrent is already stopped, write no new marker/)
  // Updated: only a qBittorrent stopped on purpose stays stopped; a crashed one gets a marker and returns through step 6.
  assert.match(ladder, /already stopped on purpose and no open marker exists, the ladder repairs Gluetun but never starts qBittorrent/)
  assert.match(ladder, /unless it crashed \(it is stopped, but not on purpose, as step 4 defines it\) and no open marker exists: then write the marker, with its `State\.FinishedAt` as the stop time, so that step 6 starts it through "Start a Gluetun dependent safely"/)
  // Updated: step 6 now serves every dependent, so it skips only this qBittorrent instead of being skipped.
  assert.match(ladder, /never starts qBittorrent: step 6 skips it, and the report says that qBittorrent was stopped before the audit/)
  const m = stackFix('qBittorrent stopped by an earlier audit.')
  assert.match(m, /If qBittorrent runs, a person or a different tool started it\. First write the start time into the marker, with the note "started outside the audit"/)
  assert.match(m, /The audit will not start this qBittorrent after a later stop by the user/)
  assert.match(m, /Then do the qBittorrent-side check\. If it passes, nothing more is needed\. If it fails, the VPN ladder runs: on a Leak, the standing stop rule stops qBittorrent first; otherwise ladder step 1 stops it\. Each of those stops writes a new marker/)
  // No branch leaves an open marker on a running qBittorrent.
  assert.doesNotMatch(m, /leave qBittorrent running and the marker open/)
  // The early write also leaves a qBittorrent that was stopped before the audit alone.
  assert.match(flat(earlyWrite()), /If the dependent is already stopped, do not stop it, and write no new marker: the audit never starts a dependent that was stopped on purpose with no open marker/)
  assert.match(stackFix('Interface only.'), /If qBittorrent runs with no open marker/)
})

test('the IP rule is in Step 1, where the leak check reads wan_ip and exit_ip', () => {
  const s1 = section('Step 1')
  const rule = s1.indexOf('Never print an IP')
  assert.ok(rule >= 0, 'Step 1 has no IP print rule')
  assert.ok(rule < s1.indexOf('**The leak check.**'), 'the IP rule comes after the leak-check reads')
  assert.match(flat(s1), /family result \(equal, different, no route, or unknown\)/)
})

test('seed limits: the later limit counts only when both are set; an off or -1 limit removes nothing', () => {
  assert.match(stackFix('Seed lifecycle.'), /Use the later of the two only when both the live limit and the recorded limit are set\. If either one is off or -1, no seed limit is set: report it as a decision for the user, and remove nothing/)
})

test('Step 3 prints only the named qBittorrent preference fields', () => {
  assert.match(flat(section('Step 3')), /Print only these fields\. Never print the full preferences: they hold passwords/)
})

// --- Tester additions, round 3: the start-path trace ---------------------------
//
// Trace of every path that can start qBittorrent, built from the text: the early
// write and the Leak bullet hand off to the VPN ladder; the ladder (step 6), the
// probe (step 6), and the earlier-audit marker bullet each call "Start qBittorrent
// safely" after a Gluetun-side pass. The first test pins that trace. The DEFECT
// PROOFS below each name a state that the trace reaches and the text leaves wrong
// or undefined. A compose check in an isolated docker:dind (Compose v5.8.0) backs
// two of them: after a Gluetun `docker restart`, a running qBittorrent keeps a
// `NetworkMode` that still names the current Gluetun ID but loses every interface
// except loopback; and `up --no-start --no-deps` recreates a misrouted
// qBittorrent, running or stopped, into the `created` state.

test('start-path trace: the only callers of the procedure are the ladder, the probe, and the marker bullet, each after a Gluetun-side pass', () => {
  const callers = []
  for (const b of bullets(stackFixes())) {
    if (b.startsWith('**Start a Gluetun dependent safely.**')) continue
    const title = (b.match(/^\*\*([^*]+)\*\*/) ?? [])[1]
    for (const m of b.matchAll(/run "Start a Gluetun dependent safely"/g)) {
      callers.push(title)
      const before = b.slice(Math.max(0, m.index - 80), m.index)
      assert.match(before, /\bpass(es|ed)\b/, `${title} calls the procedure with no pass gate right before it: ...${before}`)
    }
  }
  assert.deepEqual([...new Set(callers)].sort(), ['Port or encryption-preset probe.', 'VPN ladder.', 'qBittorrent stopped by an earlier audit.'])
  // The Leak bullet reaches the procedure only through the ladder.
  assert.match(stackFix('Leak.'), /from ladder step 6/)
  // The closed restart list names the same callers.
  assert.match(hardLimit('Restart any container.'), /called from the VPN ladder, the probe, the Leak fix, or the marker fix/)
})

// DEFECT PROOF. The early write stops qBittorrent when `exit_ip` equals `wan_ip`
// "in either IP family", and the leak check reads IPv6 when the host has it. But
// the two checks that gate the restart ("The Gluetun-side check" and "The
// qBittorrent-side leak check") compare one exit IP with `wan_ip`, with no IP
// family. On a host with IPv6, a tunnel that carries IPv4 while IPv6 leaves the
// home line (the classic IPv6 leak) passes both checks on IPv4, and the procedure
// starts qBittorrent into the same leak that stopped it. Invariant: a check that
// gates a start is never weaker than the trigger that stopped qBittorrent.
test('the Gluetun-side check and the qBittorrent-side leak check compare each IP family that the leak check reads', () => {
  const sf = flat(stackFixes())
  // Retargeted in round 4: the guidance renames "the qBittorrent-side leak check" to "the qBittorrent-side check".
  for (const name of ['The Gluetun-side check:', 'The qBittorrent-side check:']) {
    const at = sf.indexOf(`**${name}**`)
    assert.ok(at >= 0, `no "${name}" definition`)
    const def = sf.slice(at, sf.indexOf(' - **', at + 5) > 0 ? sf.indexOf(' - **', at + 5) : at + 400)
    assert.match(def + ' ' + (sf.match(/Both checks [^.]*\./) ?? [''])[0], /IP famil|IPv6|each family|both families/i,
      `"${name}" gates a qBittorrent start but compares one IP, while the early write stops on a leak in either family: "${def.slice(0, 200)}"`)
  }
})

// DEFECT PROOF. Probe step 6 says the probe succeeded only "If its leak check
// passes", and step 7 handles only "If a check fails". "Start a Gluetun dependent safely"
// has two more outcomes that run no leak check: (1) it keeps qBittorrent stopped
// as a compose routing fault, and (2) with no open marker (the user stopped
// qBittorrent before the audit, so ladder step 1 wrote none) it never starts
// qBittorrent. In both, the candidate made the Gluetun-side check pass, yet the
// probe has no result for it. Read literally (success needs the leak check), the
// probe tries the next candidate on a working tunnel, then writes the original,
// failing value back: it reverts its own fix. The text must give the probe a
// result for a Gluetun-side pass that ends with no qBittorrent start.
test('the probe gives a result when the Gluetun-side check passes but the procedure does not start qBittorrent', () => {
  const b = flat(rawBullet(stackFixes(), 'Port or encryption-preset probe.'))
  const defined = /routing fault|no open marker|(does|did) not start qBittorrent|without a qBittorrent start|ends? (the procedure )?with qBittorrent stopped/i.test(b) ||
    /Gluetun-side check pass(es|ed)[^.]*(keep|succeed|success|candidate)/i.test(b)
  const tail = b.slice(b.indexOf('6. '), b.indexOf('8. '))
  assert.ok(defined, `the probe defines success only through the qBittorrent-side leak check: "${tail}"`)
})

// DEFECT PROOF. The VPN tunnel row says a pass "Proves: ... qBittorrent is bound
// to it", but every input of the row is read from Gluetun or from Docker config:
// `tunnel_up` (inside Gluetun), `NetworkMode` (inspect), `current_network_interface`
// (a qBittorrent preference), and `exit_ip` (inside Gluetun). The dind check above
// shows the gap: after a Gluetun `docker restart` (which this skill and the
// Gluetun auto-healer both do), a running qBittorrent keeps the matching
// `NetworkMode` and keeps its preference, but has only loopback. The row passes,
// the ladder never runs, and the client-fault rule only reports `disconnected`.
// Invariant: a pass that claims qBittorrent is bound to the tunnel must rest on
// a read from qBittorrent's side (or on a start-order compare of the containers).
test('VPN tunnel row: the "qBittorrent is bound to it" proof rests on a read from qBittorrent\'s side, not only Gluetun and Docker config', () => {
  const r = stackHealthRows()['VPN tunnel']
  assert.match(r.pass, /qBittorrent is bound to it/)
  assert.match(r.pass, /inside qBittorrent|qBittorrent-side|from qBittorrent|StartedAt|started (after|before)|start time/i,
    `the row proves a binding from Gluetun-side reads only: "${r.pass}"`)
})

// DEFECT PROOF. Step 1 says that a qBittorrent attached to a gone or stopped
// non-Gluetun container is offline and that "Step 5 reattaches it". The only Step 5
// path for it is the VPN ladder (the VPN tunnel row is a fault). Ladder step 1:
// if qBittorrent "is already stopped and no open marker exists, the ladder
// repairs Gluetun but never starts qBittorrent". The dind check shows the stopped
// form is real: a `docker restart` of a qBittorrent whose Gluetun was removed
// fails and leaves it exited (the same happens on a host reboot). So for a stopped
// offline qBittorrent, Step 1 promises a reattach that Step 5 forbids. Either
// text may change; they must agree.
// Modified in round 4 (tester): the old body returned early unless the exact
// words "Step 5 reattaches it" were present. The text now says "the VPN ladder
// reattaches it in Step 5", so the test passed while asserting nothing. It now
// asserts the agreement itself: every reattach promise in the offline paragraph
// is conditioned on a running qBittorrent, and the stopped, no-marker case is
// left alone, as ladder step 1 says.
// Updated in gate round 1: the paragraph now covers each dependent ("the dependent
// is offline"), and the no-marker branch is narrowed to a dependent stopped on purpose.
test('Step 1\'s offline "Step 5 reattaches it" agrees with the ladder, which never starts a qBittorrent that was stopped with no marker', () => {
  const paras = section('Step 1').split(/\n\s*\n/).filter((p) => p.includes('the dependent is offline'))
  assert.equal(paras.length, 1, `Step 1 has ${paras.length} "the dependent is offline" paragraphs, not 1`)
  const sentences = flat(paras[0]).split(/(?<=\.) /)
  const promises = sentences.filter((s) => /reattach/i.test(s))
  assert.ok(promises.length >= 1, 'the offline paragraph no longer says how the dependent is reattached; update this test')
  for (const s of promises) {
    assert.match(s, /^If the dependent runs\b/, `an offline reattach promise is not conditioned on a running dependent: "${s}"`)
  }
  assert.ok(sentences.some((s) => /^If it is stopped on purpose and no open marker exists\b/.test(s)), 'the offline paragraph has no branch for a dependent stopped on purpose with no open marker')
  assert.ok(sentences.some((s) => /^The audit does not start it\.$/.test(s)), 'the offline paragraph does not say that the audit leaves a stopped, unmarked dependent alone')
  assert.match(flat(stackFix('VPN ladder.')), /already stopped on purpose and no open marker exists, the ladder repairs Gluetun but never starts qBittorrent/)
})

// --- Round 4: route states, one stop rule, three outcomes ----------------------
//
// Leak and Safe are defined once in Step 1; one standing rule stops qBittorrent on
// a Leak; the start procedure has three named outcomes. A pass proves only that
// the text says so.

test('"IP family that counts" is in the Safe definition and both checks; only Step 1 defines Leak, Safe, Unproven, and the family rules', () => {
  const s1 = flat(section('Step 1'))
  assert.equal(s1.split('An IP family counts only when the host itself gets an answer').length - 1, 1, 'the counting rule is not stated exactly once in Step 1')
  const safe = s1.match(/\*\*Safe:\*\*[^*]*/)
  assert.ok(safe && safe[0].includes('IP family that counts'), 'the Safe definition does not name the IP families that count')
  const sf = flat(stackFixes())
  for (const name of ['The Gluetun-side check:', 'The qBittorrent-side check:']) {
    const def = (sf.match(new RegExp(`\\*\\*${name}\\*\\*[^*]*`)) ?? [''])[0]
    assert.ok(def.includes('each IP family that counts'), `"${name}" does not name each IP family that counts`)
  }
  for (const t of ['**Leak:**', '**Safe:**', '**Unproven:**']) assert.equal(s1.split(t).length - 1, 1, `Step 1 does not define ${t} exactly once`)
  const outside = skill.replace(section('Step 1'), '')
  assert.doesNotMatch(outside, /\*\*(Leak|Safe|Unproven):\*\*/, 'a route state is defined outside Step 1')
  for (const t of ['present and different', 'first 48 bits']) assert.ok(!outside.includes(t), `"${t}" appears outside Step 1`)
  assert.match(s1, /Safe is stricter than no Leak/)
})

// Updated: the scan now also sees stops of SABnzbd, the second Gluetun dependent
// ("stop that dependent", "stop the dependent", "stop that container").
test('a dependent stop is only in the standing stop rule (with the early write), ladder step 1, and the procedure undo of its own start', () => {
  // Imperative stops; "do not stop" and "keep qBittorrent stopped" are not stops.
  const stopRe = /(?<!not )\bstop (the |that )?(qBittorrent|SABnzbd|dependent|container)( container)?\b/i
  const allowed = [
    /^\*\*The standing stop rule\.\*\*/, // the one rule
    /^\*\*The one early write\.\*\*/, // the rule applied before Step 5
    /^1\. Before the first step, if qBittorrent runs, stop qBittorrent/, // ladder step 1, a repair step
    /^5\. Wait for the tunnel: .* On a fault that is not a Leak, stop the dependent \(`docker stop`\) and open its marker: the ladder fails\. On cannot evaluate, stop the dependent \(`docker stop`\), open its marker, and report it/, // ladder step 5 undoes the start of its own `up`
    /^- \*\*c\.\*\* Do the dependent-side check\. If it does not pass \(a fault or cannot evaluate\), stop the dependent \(`docker stop`\) to undo this start/, // the procedure's "stopped again"
  ]
  let seen = 0
  for (const para of skill.split(/\n(?=\s*(?:- |\d+\. |\*\*)|\n)/)) {
    const t = para.trim()
    if (!stopRe.test(t)) continue
    seen++
    assert.ok(allowed.some((re) => re.test(t)), `a dependent stop outside the allowed places: ${t.slice(0, 140)}`)
  }
  assert.ok(seen >= 4, `only ${seen} dependent stops found; the scan is not seeing them`)
  assert.match(flat(stackFixes()), /This rule is the only text that stops a dependent for a Leak/)
  assert.match(flat(stackFixes()), /Three other stops exist, and none is a leak response: ladder step 1, which is a repair step, ladder step 5, which undoes the start of its own `up`, and step c of "Start a Gluetun dependent safely", which undoes its own start/)
  assert.match(stackFix('VPN ladder.'), /This stop is a repair step, not a leak response/)
  assert.match(stackFix('qBittorrent stopped by an earlier audit.'), /on a Leak, the standing stop rule stops qBittorrent first; otherwise ladder step 1 stops it/)
  assert.match(flat(section('Step 6')), /If a recheck finds a Leak while a dependent runs, the standing stop rule applies/)
})

test('every caller of "Start a Gluetun dependent safely" handles all three outcomes', () => {
  const outcomes = ['"started"', '"stopped again"', '"not started"']
  const p = procedure()
  for (const o of outcomes) assert.ok(p.includes(`The outcome is ${o}`), `the procedure never ends with ${o}`)
  const ladder = flat(stackFix('VPN ladder.'))
  for (const o of outcomes) assert.ok(ladder.includes(o), `ladder step 7 does not handle ${o}`)
  const probe = flat(stackFix('Port or encryption-preset probe.'))
  assert.match(probe, /Report its outcome \("started", "stopped again", or "not started"\) separately/)
  const marker = stackFix('qBittorrent stopped by an earlier audit.')
  assert.match(marker, /After "started", nothing more is needed\. After "stopped again" or "not started", qBittorrent stays stopped and the marker stays open/)
  assert.match(stackFix('Leak.'), /ladder step 7 handles its outcome/)
  assert.match(flat(section('Step 6')), /Report the outcome of each call: "started", "stopped again", or "not started"/)
})

// --- Round 5: three route states and three-valued checks ------------------------
//
// The ruling on the IPv6 and missed-read gaps: a family counts only when the host
// gets an answer in it, each family gives one of four results, and Unproven is
// cannot evaluate. A pass proves only that the text states these rules.

const step1Flat = () => flat(section('Step 1'))
const defOf = (label) => (step1Flat().match(new RegExp(`\\*\\*${label}\\*\\*[^*]*`)) ?? [''])[0]

test('Q1 trace: Safe needs one different family and lets the others be different or no route', () => {
  const safe = defOf('Safe:')
  assert.match(safe, /at least one IP family that counts is different/)
  assert.match(safe, /different or no route/)
})

test('Q2 trace: reading an IP retries with two services, and Unproven blocks starts but never stops a running qBittorrent', () => {
  const s1 = step1Flat()
  const reading = s1.slice(s1.indexOf('**Reading an IP.**'), s1.indexOf('**The family results.**'))
  for (const t of ['at most 3 tries', 'at least 2 echo services', 'missing only when all 3 tries miss']) assert.ok(reading.includes(t), `"Reading an IP" lacks "${t}"`)
  const unproven = defOf('Unproven:')
  for (const t of ['never a fault', 'blocks every start', 'stops no running dependent']) assert.ok(unproven.includes(t), `Unproven lacks "${t}"`)
})

test('fail-closed family: a family that memory records but the host cannot reach makes the leak check cannot evaluate', () => {
  assert.match(step1Flat(), /If memory records that the host reaches the internet in a family, and the host gets no answer in it, the leak check is cannot evaluate/)
})

test('IPv6 equality compares the first 48 bits', () => {
  assert.match(defOf('equal:'), /first 48 bits/)
})

test('no-route evidence is a missing default route or an immediate local error; a timeout is unknown', () => {
  const nr = defOf('no route:')
  assert.match(nr, /no default route/)
  assert.match(nr, /fails at once with a local error/)
  assert.match(defOf('unknown:'), /a timeout/)
})

test('the two checks are three-valued: cannot evaluate never starts anything and stops a dependent only in step c', () => {
  const sf = flat(stackFixes())
  for (const t of ['A check fails only on a fault', 'never starts the VPN ladder, ladder steps 2 to 4, or the probe', 'It never starts a dependent', 'It stops a dependent only in step c']) {
    assert.ok(sf.includes(t), `Stack fixes lacks "${t}"`)
  }
})

test('probe and ladder: cannot evaluate never starts the probe, stops it with the candidate kept, and does not fail the ladder', () => {
  const probe = flat(rawBullet(stackFixes(), 'Port or encryption-preset probe.'))
  assert.match(probe, /was still a fault\. Cannot evaluate never starts the probe/)
  assert.match(probe, /cannot evaluate, stop the probe: keep the candidate/)
  assert.match(flat(stackFix('VPN ladder.')), /If the Gluetun-side check of step 5 is cannot evaluate, the ladder does not fail/)
})

test('table: the VPN tunnel row rests on both checks, the VPN leak row needs no unknown family, and fault beats cannot evaluate', () => {
  const rows = stackHealthRows()
  assert.ok(!rows['VPN tunnel'].pass.includes('`exit_ip` is present'), 'the VPN tunnel Pass still has the bare exit_ip read')
  for (const n of ['Gluetun-side check', 'qBittorrent-side check']) assert.ok(rows['VPN tunnel'].pass.includes(n), `the VPN tunnel Pass lacks the ${n}`)
  assert.match(rows['VPN leak'].pass, /no IP family that counts is unknown/)
  assert.match(flat(stackHealth()), /If a row matches both Fault and Cannot evaluate, the result is fault/)
})

test('marker bullet: both branches say what cannot evaluate does', () => {
  const raw = rawBullet(stackFixes(), 'qBittorrent stopped by an earlier audit.')
  const branches = raw.split(/\n\s+- /).slice(1).map(flat)
  assert.equal(branches.length, 2, `the marker bullet has ${branches.length} branches`)
  for (const b of branches) assert.match(b, /cannot evaluate/, `a marker branch has no cannot-evaluate sentence: ${b.slice(0, 80)}`)
})

test('privacy: no IPv4 or IPv6 literal anywhere in the skill', () => {
  assert.doesNotMatch(skill, /\b\d{1,3}(\.\d{1,3}){3}\b/, 'an IPv4 literal')
  // Three or more hex groups joined by colons, or a "::" next to a hex group, is an IPv6 shape.
  assert.doesNotMatch(skill, /\b[0-9a-f]{1,4}(:[0-9a-f]{1,4}){2,7}\b|\b[0-9a-f]{1,4}::|::[0-9a-f]{1,4}\b/i, 'an IPv6 literal')
})

// --- Tester additions, round 4: the case where no route state applies ----------
//
// Step 1 judges a family only when it counts, and the checks map Safe to pass,
// Unproven to cannot evaluate, and "any other result" to fault. With
// `NetworkMode` on the current Gluetun, Leak needs an equal family, Safe needs a
// different one, and Unproven needs an unknown one. So when no IP family counts
// (both echo services miss three times on the host, or the host line blips),
// none of the three names applies: Step 1 calls that leak check cannot evaluate,
// but the two checks fall through to fault (or, read as "meet Safe in each of
// zero families", to a vacuous pass). A fault there starts the VPN ladder (stop
// qBittorrent, refresh, restart Gluetun) and then the probe (up to two `.env`
// edits and Gluetun recreates), which the ruling forbids on cannot evaluate; a
// vacuous pass starts qBittorrent with no family judged. A pass of the tests
// below proves only that the text closes the case.

const checksPara = () => {
  const sf = flat(stackFixes())
  const from = sf.indexOf('These fixes use two checks.')
  const to = sf.indexOf('Both checks obey the IP rule in Step 1.')
  assert.ok(from >= 0 && to > from, 'the two-checks paragraph moved; update this test')
  return sf.slice(from, to)
}

test('positive control: with `NetworkMode` on the current Gluetun, each route state needs at least one counting family', () => {
  // Pins the premise of the defect proofs below: if a state stops needing one, they must be revisited.
  assert.match(defOf('Leak:'), /the family result is equal in any IP family that counts/)
  assert.match(defOf('Safe:'), /at least one IP family that counts is different/)
  assert.match(defOf('Unproven:'), /at least one is unknown/)
  // An unreadable input sits between the two sentences: it is cannot evaluate, so "Any other result" stays a real fault.
  assert.match(checksPara(), /Each check passes on Safe and is cannot evaluate on Unproven\. If a value that the check needs cannot be read \(the state of Gluetun, `tunnel_up`, or `NetworkMode`\), the check is cannot evaluate, unless a value that was read already makes it a fault\. Any other result is a fault\./)
  assert.match(step1Flat(), /If no IP family counts, the leak check is cannot evaluate\./)
})

// DEFECT PROOF. Invariant (the ruling, and "A check fails only on a fault"): a
// check whose inputs could not be read is cannot evaluate, never a fault and
// never a pass. Step 1 already says so for the leak check; the checks that gate
// the ladder, the probe, and every start do not.
test('the Gluetun-side and qBittorrent-side checks are cannot evaluate, not a fault, when no IP family counts', () => {
  const where = defOf('Unproven:') + ' ' + checksPara()
  // "no IP family that counts is equal" (in Unproven) is not this case: the phrase must end the clause.
  assert.match(where, /\bno (IP )?family counts\b|\bno (IP )?family that counts(?! is)\b|\bzero (IP )?families\b|leak check (is|was|gave) cannot evaluate[^.]*(each|both|the) checks?[^.]*cannot evaluate|(each|both|the) checks? (is|are) cannot evaluate[^.]*leak check (is|was|gave) cannot evaluate/i,
    'with zero counting families neither Safe nor Unproven applies, so "Any other result is a fault" makes both checks a fault: ' +
    'a host blip or two silent echo services then runs the VPN ladder and the probe (compose edits) on unreadable inputs')
})

// DEFECT PROOF. Invariant (the round-3 class): a check that gates a start is
// never weaker than the leak check. Step 1 makes the leak check cannot evaluate
// when memory records a family that the host cannot reach. The checks judge only
// families that "count" (the host got an answer), so with the recorded family
// silent and another family answering, a check can pass Safe on the other family
// alone, and "Start a Gluetun dependent safely" starts qBittorrent with the family that
// the host is known to use never judged.
test('the start-gating checks carry the leak check\'s fail-closed rule for a recorded family with no answer', () => {
  const counting = (step1Flat().match(/An IP family counts only when[^.]*\./) ?? [''])[0]
  const carried = /memory records|recorded/i.test(counting) ||
    /memory records|recorded famil|leak check (is|was|gave) cannot evaluate/i.test(checksPara() + ' ' + defOf('Safe:') + ' ' + defOf('Unproven:'))
  assert.ok(carried, `the fail-closed rule for a recorded family lives only in the leak check; the checks judge only "${counting}"`)
})

// --- Round 6: every input lands in one route state --------------------------------
//
// One test per guidance step 3-8 of the fourth gate round, each pinning the exact
// new sentence. A pass proves only that the text states the rule.

test('the Gluetun-side check is a fault when Gluetun is stopped, and the NetworkMode part of Unproven does not apply there', () => {
  assert.match(flat(stackFixes()), /The `NetworkMode` part of Safe and of Unproven does not apply\. If Gluetun is stopped, or `tunnel_up` is false, the check is a fault, even when a read is unknown\./)
})

test('table rule: a row that matches both Pass and Cannot evaluate is cannot evaluate', () => {
  assert.match(flat(stackHealth()), /If a row matches both Fault and Cannot evaluate, the result is fault\. If a row matches both Pass and Cannot evaluate, the result is cannot evaluate\./)
})

test('a start time goes into every open marker', () => {
  assert.match(stackFix('qBittorrent stopped by an earlier audit.'), /When a step writes a start time into the marker, it writes it into every open marker\./)
})

test('the stopped branch compares State.StartedAt with the marker stop time, and step c records its own stop time', () => {
  const m = flat(rawBullet(stackFixes(), 'qBittorrent stopped by an earlier audit.'))
  assert.match(m, /If qBittorrent is stopped, first read its start time \(`docker inspect --format '\{\{\.State\.StartedAt\}\}'`\)\. If it is later than the stop time in the open marker, a person or a different tool started qBittorrent after the audit stopped it: write the start time into the marker, with the note "started outside the audit", do not start qBittorrent, and report it\. Otherwise, do the Gluetun-side check\./)
  assert.match(procedure(), /keep the marker open, write the time of this stop into it as its stop time, and report the result/)
})

test('the running branch says which rule stops qBittorrent when its check fails', () => {
  assert.match(stackFix('qBittorrent stopped by an earlier audit.'), /If it fails, the VPN ladder runs: on a Leak, the standing stop rule stops qBittorrent first; otherwise ladder step 1 stops it\. Each of those stops writes a new marker\./)
})

test('the probe never repeats across runs after every candidate failed the Gluetun-side check', () => {
  const raw = rawBullet(stackFixes(), 'Port or encryption-preset probe.')
  const gate = flat(raw.slice(0, raw.indexOf('Then do these steps')))
  assert.match(gate, /- No kept run folder records a probe that ended with no passing candidate, a probe that stopped on cannot evaluate, or an original value with no recorded ending\. If one does, make no probe, and put the key under "Needs your decision" with each original value that those records hold\./)
  assert.ok(gate.indexOf('Try at most 2 candidates in a run') < gate.indexOf('No kept run folder records a probe'), 'the cross-run gate is not after the candidate bullet')
})

// --- Unreadable inputs, marker stop times, and the probe record ----------------
//
// A value that cannot be read must not fall through to "Any other result is a
// fault": a fault starts the ladder, and ladder step 1 stops qBittorrent.
test('an unreadable Gluetun state, tunnel_up, or NetworkMode is cannot evaluate, not a fault', () => {
  const fixes = subsection(section('Step 5'), 'Stack fixes').replace(/\s+/g, ' ')
  assert.match(fixes, /If a value that the check needs cannot be read \(the state of Gluetun, `tunnel_up`, or `NetworkMode`\), the check is cannot evaluate, unless a value that was read already makes it a fault\. Any other result is a fault\./)
})

test('every marker holds a stop time, the latest one counts, and a marker with no stop time starts nothing', () => {
  const fixes = subsection(section('Step 5'), 'Stack fixes').replace(/\s+/g, ' ')
  assert.match(fixes, /Each step that stops qBittorrent and writes a marker writes the stop time into it: the `State\.FinishedAt` of qBittorrent/)
  assert.match(fixes, /If more than one marker is open, the latest stop time counts/)
  assert.match(fixes, /If an open marker has no stop time, do not start qBittorrent: put it under "Needs your decision"/)
})

test('the probe records the result that the cross-run probe gate reads', () => {
  const fixes = subsection(section('Step 5'), 'Stack fixes').replace(/\s+/g, ' ')
  assert.match(fixes, /record in the run folder that the probe ended with no passing candidate, and report it/)
  assert.match(fixes, /record in the run folder that the probe stopped on cannot evaluate/)
  assert.match(fixes, /No kept run folder records a probe that ended with no passing candidate, a probe that stopped on cannot evaluate, or an original value with no recorded ending/)
})


// --- Tester additions, round 5: a counting family set that is all "no route" ----
//
// With `NetworkMode` on the current Gluetun and no counting family equal: Safe
// needs at least one family that is different, and Unproven needs zero counting
// families or at least one unknown. So when every counting family is "no route",
// neither applies, and Leak does not apply either. The round-3 dind check in this
// file shows the input is real: after a Gluetun `docker restart`, a running
// qBittorrent keeps a `NetworkMode` on the current Gluetun ID but has only
// loopback, so `ip -4 route show default` (and `-6`) print nothing, which is the
// "no route" evidence in every family. The checks
// still fall through to "Any other result is a fault", so no start or stop goes
// wrong today; the defect is that Step 1 judges the route "with these three
// names", the rework claimed to make them cover every input, and this input has
// no name. Any fix passes: name the case in a definition, or add a catch-all
// sentence to the route-state paragraph.
test('every counting family "no route" (a qBittorrent left with only loopback) lands in one named route state', () => {
  // Premise: if a definition changes, revisit the reasoning above.
  assert.match(defOf('Safe:'), /at least one IP family that counts is different/)
  const s1 = step1Flat()
  const para = s1.slice(s1.indexOf('**The route states.**'), s1.indexOf('**The one early write.**'))
  assert.ok(para.length > 100, 'the route-state paragraph moved; update this test')
  // Safe's own "each other ... different or no route" needs a different family, so it does not count here.
  // defOf runs to the next asterisk, so Unproven also carries the "Safe is stricter" sentence,
  // which says only that no route is not a Leak: it names no state for this input either.
  const states = ['Leak:', 'Safe:', 'Unproven:'].map(defOf).join(' ')
    .replace('each other IP family that counts is different or no route', '')
    .replace(/Safe is stricter than no Leak:[^.]*\./, '')
  const named = /no route/i.test(states)
  const catchAll = /\b(any other (route|result|input|case)|none of the (three|names|states)|otherwise|every other (route|input|case))\b/i.test(para)
  assert.ok(named || catchAll,
    'with `NetworkMode` on the current Gluetun and every counting family "no route", Step 1 gives no route state: ' +
    'Safe needs a different family, Unproven needs an unknown one (or none counting), and Leak needs an equal one')
})

// --- Round 7: start preconditions in step a, the tunnel wait, probe records -------
//
// One test per guidance step 1-8 of the fifth gate round, each pinning the exact
// new sentence. A pass proves only that the text states the rule.

test('Step 1 names every other route: none of the three names, not a Leak, and a fault for each check', () => {
  assert.match(step1Flat(), /Any other route, for example `NetworkMode` on the current Gluetun with every IP family that counts no route, is none of the three names\. It is not a Leak, and each check in "Stack fixes" is a fault on it\./)
})

test('step a refuses a start when a marker has no stop time or qBittorrent started after the latest stop', () => {
  assert.match(procedure(), /Also run it only when every open marker of the dependent has a stop time, and the start time of the dependent \(`docker inspect --format '\{\{\.State\.StartedAt\}\}'`\) is not later than the latest stop time\. If either is not true, do not start the dependent, keep the marker open, and report it\. The outcome is "not started"\./)
})

test('marker times come from the Docker host clock: FinishedAt for a stop, StartedAt for a start', () => {
  assert.match(flat(stackFixes()), /Each step that stops qBittorrent and writes a marker writes the stop time into it: the `State\.FinishedAt` of qBittorrent \(`docker inspect --format '\{\{\.State\.FinishedAt\}\}'`\), read right after the stop\. Write each start time the same way, from `State\.StartedAt`, so that every time in the marker comes from the clock of the Docker host\./)
})

test('ladder step 5 and probe step 6 wait at most 2 minutes for the tunnel before the Gluetun-side check', () => {
  assert.match(flat(stackFix('VPN ladder.')), /5\. Wait for the tunnel: read `tunnel_up` every 10 seconds until it is true, for at most 2 minutes\. Then do the Gluetun-side check\./)
  assert.match(flat(stackFix('Port or encryption-preset probe.')), /6\. Wait for the tunnel as ladder step 5 says\. Then do the Gluetun-side check\./)
})

test('the probe writes the original value back when the run has no candidate left, and records both endings for the gate', () => {
  const b = flat(stackFix('Port or encryption-preset probe.'))
  assert.match(b, /When this run has no candidate left to try \(every listed candidate was tried, or 2 were tried in this run\), and each one failed the Gluetun-side check, write the original value back\. Then recreate Gluetun the same way, keep the marker open, record in the run folder that the probe ended with no passing candidate, and report it\./)
  assert.match(b, /keep qBittorrent stopped and the marker open, record in the run folder that the probe stopped on cannot evaluate, and put the key under "Needs your decision"/)
  assert.match(b, /No kept run folder records a probe that ended with no passing candidate, a probe that stopped on cannot evaluate, or an original value with no recorded ending\. If one does, make no probe, and put the key under "Needs your decision" with each original value that those records hold\./)
})

test('ladder step 7 names the unknown family or the unreadable value, in both places', () => {
  const b = flat(stackFix('VPN ladder.'))
  assert.equal(b.split('the report names the unknown IP family, or the value that could not be read').length - 1, 2)
  assert.doesNotMatch(b.replace(/the report names the unknown IP family, or the value that could not be read/g, ''), /names the unknown IP family/)
})

// Updated: narrowed to "stopped on purpose"; a crashed dependent returns through the ladder's Gluetun `up`.
test('the early write never starts a dependent that was stopped on purpose with no open marker', () => {
  assert.match(flat(earlyWrite()), /the audit never starts a dependent that was stopped on purpose with no open marker\./)
})

test('the report names the restart-policy limit only for policies that restart a stopped container', () => {
  assert.match(flat(section('Step 7')), /If the restart policy of the container is not `no` or `unless-stopped`, say that a `docker stop` can last only until Docker or the host restarts\./)
})

// --- Marker times and the tunnel wait: scope and unreadable values -------------
test('the marker time rule covers every stop and start, and an unreadable time starts nothing', () => {
  const fixes = subsection(section('Step 5'), 'Stack fixes').replace(/\s+/g, ' ')
  assert.match(fixes, /This rule covers every stop and every start of qBittorrent in this skill, the early write in Step 1 and step c of "Start a Gluetun dependent safely" included/)
  assert.match(fixes, /If a time that a compare needs cannot be read, do not start qBittorrent, and report it/)
})

test('a read from the tunnel wait never decides the Gluetun-side check', () => {
  const fixes = subsection(section('Step 5'), 'Stack fixes').replace(/\s+/g, ' ')
  assert.match(fixes, /Then do the Gluetun-side check\. The check does its own fresh reads, and judges only those\. A read from the wait never decides the check\./)
})


// --- Tester additions, round 6: Docker facts behind the marker and report rules ---
//
// An isolated docker:dind check (Engine 29.10.1, Compose v5.8.0) backs these:
// - `docker stop` sets State.FinishedAt and keeps State.StartedAt; `docker start`
//   sets StartedAt later than the last FinishedAt. So "StartedAt later than the
//   marker stop time" means a start after that stop.
// - After a daemon restart, a stopped container with `--restart always` runs again,
//   and so does `--restart on-failure` when the stop ended with a non-zero code
//   (a SIGKILL after the stop timeout gives 137). `no` and `unless-stopped` stay
//   stopped. The new StartedAt is later than the stop, so the marker compare sees
//   that start.
// - `compose up --no-start` recreates a container with StartedAt and FinishedAt
//   both 0001-01-01T00:00:00Z (Docker's zero time), and a recreated Gluetun gets a
//   new ID while a stopped qBittorrent keeps `NetworkMode` on the old one.

test('the restart-policy report line exempts only `no` and `unless-stopped`, never `always` or `on-failure`', () => {
  const line = flat(section('Step 7')).match(/[^.]*restart policy[^.]*\./)
  assert.ok(line, 'Step 7 has no restart-policy sentence')
  const exempt = line[0].match(/is not ([^,]*?), say/)
  assert.ok(exempt, `the restart-policy sentence names no exempt set: ${line[0]}`)
  const named = [...exempt[1].matchAll(/`([a-z-]+)`/g)].map((m) => m[1]).sort()
  assert.deepEqual(named, ['no', 'unless-stopped'],
    'dind: a stopped container with `always`, or `on-failure` after a non-zero stop code, runs again after a daemon restart')
})

test('the new catch-all route passes the VPN leak row and fails the VPN tunnel row, so the ladder (not the early write) handles it', () => {
  // A qBittorrent left with only loopback is "not a Leak": the early write stops
  // only on a Leak, so ladder step 1 must be the stop. That needs the leak row to
  // let it through and the tunnel row to fault on it.
  assert.match(step1Flat(), /It is not a Leak, and each check in "Stack fixes" is a fault on it\./)
  assert.match(flat(earlyWrite()), /If the route of a dependent is a Leak while it runs/)
  const rows = section('Step 4').split('\n')
  const leak = rows.find((l) => l.startsWith('| VPN leak |'))
  const tunnel = rows.find((l) => l.startsWith('| VPN tunnel |'))
  assert.ok(leak && tunnel, 'the VPN leak or VPN tunnel row moved')
  assert.match(leak.split('|')[2], /The route is not a Leak, and no IP family that counts is unknown/)
  assert.match(tunnel.split('|')[3], /A check is a fault/)
  assert.match(stackFix('VPN ladder.'), /Use it when the VPN leak row is a fault, the VPN tunnel row is a fault/)
})

test('every Gluetun start, restart, or recreate in the ladder and the probe is followed by the tunnel wait before the next Gluetun-side check', () => {
  const sites = [
    // Updated: ladder step 4 is now the same-`up` recreate, and the probe uses the same form.
    [rawBullet(stackFixes(), 'VPN ladder.'), /Gluetun crashed: do not start it here|up -d --force-recreate --pull never <gluetun service>/g],
    [rawBullet(stackFixes(), 'Port or encryption-preset probe.'), /up -d --pull never <gluetun service>/g],
  ]
  let seen = 0
  for (const [text, re] of sites) {
    for (const m of text.matchAll(re)) {
      seen++
      const after = text.slice(m.index)
      const check = after.search(/[Dd]o the Gluetun-side check/)
      if (check < 0) continue
      const wait = after.search(/Wait for the tunnel/)
      assert.ok(wait >= 0 && wait < check, `no tunnel wait between "${m[0]}" and the next Gluetun-side check`)
    }
  }
  assert.ok(seen >= 3, `only ${seen} Gluetun start, restart, or recreate sites found; update this test`)
})

// Proposal: a probe that a run leaves part done (the session ends after step 2
// writes a candidate, for example during the 2-minute tunnel wait) records no
// ending, so the cross-run gate lets the next run probe again. That run's step 8
// then records the candidate as "the original value", and a later write-back
// restores the candidate. Memory gets the value only "at the end", and run-folder
// rotation can delete the only record. Any fix passes, for example: gate on a kept
// run folder that records an original value with no recorded ending.
test('a probe with a recorded original value and no recorded ending blocks the next probe', () => {
  const gate = flat(rawBullet(stackFixes(), 'Port or encryption-preset probe.').split('Then do these steps')[0])
  assert.match(gate, /original value[^.]*(no|without)[^.]*(ending|result|record)/i)
})

// --- The probe never loses the original value across runs ----------------------
//
// The probe gate is an allow-list: only a recorded ending clears a probe. An
// original value with no recorded ending (a run that stopped part way) blocks
// the next probe, and the original value is in memory before the first edit.
test('probe step 6 records that the probe ended with a passing candidate', () => {
  const fixes = subsection(section('Step 5'), 'Stack fixes').replace(/\s+/g, ' ')
  assert.match(fixes, /do not write the original value back\. Record in the run folder that the probe ended with a passing candidate\./)
})

test('probe step 8 records the original value in the run folder and in memory before the edit', () => {
  const fixes = subsection(section('Step 5'), 'Stack fixes').replace(/\s+/g, ' ')
  assert.match(fixes, /Record the original value in the run folder and in memory before step 2 writes the edit, and in the report at the end\./)
  assert.doesNotMatch(fixes, /in memory at the end/)
})

test('the probe gate blocks on an original value with no recorded ending, and gives each original value to the user', () => {
  const fixes = subsection(section('Step 5'), 'Stack fixes').replace(/\s+/g, ' ')
  assert.match(fixes, /No kept run folder records a probe that ended with no passing candidate, a probe that stopped on cannot evaluate, or an original value with no recorded ending\. If one does, make no probe, and put the key under "Needs your decision" with each original value that those records hold\./)
})

// --- Two Gluetun dependents, the kill-switch probe, and the watchdog ------------
//
// Facts behind these pins: SABnzbd shares the Gluetun network namespace with
// qBittorrent; the router sends the container traffic out through a second WAN,
// so an exit IP that differs from `wan_ip` does not prove that traffic used the
// tunnel; `compose up -d --no-deps <dependent>` fails, and a Gluetun recreate
// strands each dependent that is not in the same `up`; a NAS watchdog heals
// Gluetun unless its pause file exists. A pass proves only that the skill text
// states these rules. It does not prove that the commands work on the live stack.

const killSwitch = () => {
  const s1 = flat(section('Step 1'))
  const from = s1.indexOf('**The kill-switch probe.**')
  const to = s1.indexOf('**The route states.**')
  assert.ok(from >= 0 && to > from, 'Step 1 has no kill-switch probe before the route states')
  return s1.slice(from, to)
}

test('Step 1 names each Gluetun dependent (qBittorrent and SABnzbd), its compose service, and the watchdog', () => {
  const s1 = flat(section('Step 1'))
  assert.match(s1, /each dependent of Gluetun, that is, each container that routes through the network namespace of Gluetun \(qBittorrent and SABnzbd\)/)
  assert.match(s1, /The Compose project, files, and service names of Gluetun and of each dependent/)
  assert.match(s1, /The watchdog of the VPN project, if one exists: its pause file and its log/)
  assert.match(s1, /Read the `NetworkMode` of each dependent/)
  assert.match(s1, /Run the kill-switch probe inside each dependent that runs/)
  assert.match(s1, /Judge the route of each dependent with these three names/)
  assert.match(stackRows().Gluetun.job, /VPN tunnel for qBittorrent and SABnzbd/)
})

test('kill-switch probe: an unbound read, a tunnel-bound read, and bound reads in both families on each other non-loopback interface', () => {
  const k = killSwitch()
  assert.match(k, /Run the probe inside the dependent \(`docker exec`\)/)
  // Updated: names come from /sys/class/net or have the @ifN suffix removed, and each bound read forces the interface (`if!`).
  assert.match(k, /Take the interface names of the container from `\/sys\/class\/net`, but only each entry that has an `ifindex` file \(`\/sys\/class\/net\/<name>\/ifindex` exists\)[^.]*\. Or take them from `ip -o link show` with the `@ifN` suffix removed: `eth0@if112` is `eth0`/)
  for (const t of ['The unbound read: `curl -4`', 'The tunnel read: `curl -4 --interface \'if!<tunnel interface>\'`',
    'The bound reads: `curl -4 --interface \'if!<interface>\'` and `curl -6 --interface \'if!<interface>\'`, for each interface that is not the tunnel and not loopback']) {
    assert.ok(k.includes(t), `the kill-switch probe lacks "${t}"`)
  }
  assert.match(k, /as "Reading an IP" says/)
  assert.match(k, /The probe gives one result, and prints only that result/)
})

test('kill-switch probe: the tunnel read is the positive control; any bound exit is a leak; an unrunnable probe is unproven', () => {
  const k = killSwitch()
  assert.match(k, /\*\*pass:\*\* the tunnel read gives an IP that is equal to the unbound read \(the positive control\), and no bound read gives an IP/)
  assert.match(k, /\*\*leak:\*\* a bound read gives an IP, in IPv4 or in IPv6\. The address does not matter: each exit outside the tunnel is a leak/)
  assert.match(k, /\*\*unproven:\*\* the reads cannot run \(no `curl`, no `--interface` support, an interface list that cannot be read, or a bound read that cannot run\), or the tunnel read gives no IP, or an IP that is not equal to the unbound read/)
})

test('kill-switch probe: the IPv6 rule is explicit (a -6 bound IP is a leak; a silent -6 read counts toward neither result)', () => {
  const k = killSwitch()
  assert.match(k, /A `-6` bound read that gives no IP counts toward neither pass nor unproven\. The tunnel carries no IPv6, so IPv6 has no positive control\. The pass rests on the IPv4 reads/)
  assert.match(k, /a bound read gives an IP, in IPv4 or in IPv6/)
})

test('route states carry the probe: a bound exit is a Leak, Safe needs a pass, and an unproven probe is never Safe', () => {
  assert.match(defOf('Leak:'), /Or the kill-switch probe gives leak\./)
  assert.match(defOf('Safe:'), /and the kill-switch probe gives pass\./)
  assert.match(defOf('Unproven:'), /the route is not a Leak, `NetworkMode` is `container:<current Gluetun ID>`, and either no IP family counts, or no IP family that counts is equal and at least one is unknown, or the family results alone meet Safe and the kill-switch probe gives unproven/)
  const sf = flat(stackFixes())
  assert.match(sf, /It can run while qBittorrent is stopped\. The kill-switch part of Safe and of Unproven does not apply either: the probe runs inside a dependent/)
  assert.match(sf, /show that the route of qBittorrent is Safe\. The same check on any dependent is the dependent-side check/)
})

test('VPN leak row: the wan_ip compare and the bound reads each prove their own part, and no "home line" claim is left', () => {
  const r = stackHealthRows()['VPN leak']
  assert.doesNotMatch(r.pass, /home line/)
  assert.match(r.pass, /Both hold for each dependent, and the kill-switch probe gives pass in each dependent that runs/)
  assert.match(r.pass, /Proves: at read time, the `wan_ip` compare shows that no traffic of a dependent leaves with the public IP of the host, in any IP family in which the host reaches the internet/)
  assert.match(r.pass, /The bound reads of the kill-switch probe show that a dependent cannot reach the internet outside the tunnel on any interface, so not through another WAN either/)
  assert.match(r.cannot, /the kill-switch probe gives unproven in a dependent that runs/)
})

test('the standing stop rule and the early write cover each dependent, each with its own marker', () => {
  const sf = flat(stackFixes())
  assert.match(sf, /\*\*The standing stop rule\.\*\* Whenever any read, from Step 1 to Step 6, finds a Leak in the route of a dependent while it runs, stop that dependent at once \(`docker stop`\) and open its marker: `qbittorrent-stopped-by-audit` for qBittorrent, `sabnzbd-stopped-by-audit` for SABnzbd/)
  assert.match(flat(earlyWrite()), /If the route of a dependent is a Leak while it runs/)
  assert.match(stackFix('Leak.'), /If a dependent ran, the standing stop rule stopped it and opened its marker/)
  assert.match(stackFix('qBittorrent stopped by an earlier audit.'), /SABnzbd follows this bullet and its marker rules in the same way, with its own marker, `sabnzbd-stopped-by-audit`, and its dependent-side check/)
  const rot = bullets(subsection(section('Step 5'), 'Housekeeping')).find((b) => b.startsWith('**Run folders.**'))
  assert.match(rot, /`sabnzbd-stopped-by-audit` marker/)
  assert.match(flat(section('Step 7')), /A dependent \(qBittorrent or SABnzbd\) is still stopped by the audit/)
  assert.match(flat(section('Step 6')), /If a recheck finds a Leak while a dependent runs/)
})

test('Usenet servers row checks the SABnzbd route first and never reports a provider down without a tunnel', () => {
  const r = stackHealthRows()['Usenet servers']
  assert.match(r.pass, /^If SABnzbd is a dependent, check its route first: it is Safe, as Step 1 defines it\./)
  assert.ok(r.pass.indexOf('check its route first') < r.pass.indexOf('No active server'), 'the route check is not first')
  assert.match(r.fault, /^With that route Safe, a server has an error/)
  assert.match(r.cannot, /or SABnzbd is a dependent and its route is not Safe\. With no tunnel, a server error is a VPN fault: never report a provider as down/)
})

test('"Start a Gluetun dependent safely" replaces "Start qBittorrent safely" and covers both dependents', () => {
  assert.doesNotMatch(skill, /Start qBittorrent safely/)
  const p = procedure()
  assert.match(p, /This procedure covers qBittorrent and SABnzbd, one dependent per call/)
  // Updated: the stopped recreate names Gluetun and drops --no-deps (proved on Compose 2.20.1).
  assert.match(p, /`docker compose -p <project> -f <files> up --no-start --pull never <gluetun service> <dependent service>`/)
  assert.doesNotMatch(p, /--no-start --no-deps/)
  assert.match(p, /For qBittorrent, then read `current_network_interface`/)
  for (const t of ['VPN ladder.', 'Port or encryption-preset probe.']) {
    assert.match(flat(rawBullet(stackFixes(), t)), /reattach each dependent that has an open marker: run "Start a Gluetun dependent safely" for each one/, `${t} does not reattach each stopped dependent`)
  }
})

test('the VPN ladder recreates Gluetun in one up with each dependent that is not stopped on purpose, never with --no-deps or docker restart', () => {
  const ladder = flat(rawBullet(stackFixes(), 'VPN ladder.'))
  assert.match(ladder, /4\. Recreate Gluetun in one `up`, together with each dependent that is not stopped on purpose: `docker compose -p <project> -f <files> up -d --force-recreate --pull never <gluetun service> <each such dependent service>`/)
  assert.match(ladder, /A dependent is stopped on purpose when an open marker of the audit names it, or when it is `exited` with an `ExitCode` of 0, 137, or 143 and an empty `State\.Error`/)
  // Updated: a crashed dependent goes into the `up`; only one stopped on purpose with no marker stays out.
  assert.match(ladder, /A crashed SABnzbd \(stopped, but not on purpose\) goes into this `up`, and step 5 checks it\. qBittorrent is never in this `up`: step 1 gives a running or crashed qBittorrent a marker, so it returns only through "Start a Gluetun dependent safely"\. A dependent that was stopped on purpose with no open marker stays out of this `up`, because the audit never starts it/)
  assert.match(ladder, /Never recreate Gluetun with `--no-deps`, and never `docker start` or `docker restart` it while a dependent runs: each strands a running dependent/)
  assert.match(ladder, /A dependent that this `up` leaves out returns only through "Start a Gluetun dependent safely"/)
  assert.match(ladder, /Then do the dependent-side check of each dependent that the `up` of step 4 recreated, and handle a fault or cannot evaluate in it as follows\. On a Leak, the standing stop rule applies/)
  assert.doesNotMatch(skill, /Restart Gluetun \(`docker restart`\)/)
})

test('the probe recreates Gluetun with the same dependents in one up; the Gluetun-only --no-deps recreate is gone', () => {
  const probe = flat(rawBullet(stackFixes(), 'Port or encryption-preset probe.'))
  assert.match(probe, /4\. Apply it with `docker compose -p <project> -f <files> up -d --pull never <gluetun service> <each such dependent service>`\. This `up` names the same dependents as ladder step 4, and step 6 checks them as ladder step 5 does/)
  assert.doesNotMatch(skill, /--no-deps --pull never <gluetun service>/)
  assert.match(hardLimit('Outside the stack, and host-level changes.'), /A Gluetun recreate never uses `--no-deps`/)
  assert.match(hardLimit('Restart any container.'), /The Gluetun recreate in the VPN ladder and in the port or preset probe: one `up` with each dependent that is not stopped on purpose/)
})

test('the watchdog pause file wraps the stack fixes, a stale one mails an error, and its log is a read-only input', () => {
  const sf = flat(stackFixes())
  // Updated in gate round 2: the pause covers only the writes to Gluetun or a dependent and their checks.
  const first = 'Do these before all other fixes. If memory records a watchdog with a pause file for the VPN project, create the pause file right before the first stack fix that writes to Gluetun or to a dependent (a stop, a start, a recreate, or the compose edit of the probe). Delete it after the checks of the last such fix (the VPN ladder, the probe, or "Start a Gluetun dependent safely"), before the queue fixes, on every exit path. Report a pause file you could not create or delete.'
  assert.match(sf, /Do not hold the pause file through the queue and library fixes or Step 6\./)
  assert.ok(sf.trim().startsWith(first), `the pause-file step does not follow "Do these before all other fixes.": ${sf.slice(0, 160)}`)
  assert.match(sf, /The watchdog treats a pause file older than 6 hours as stale and mails an error\./)
  assert.ok(sf.indexOf('pause file') < sf.indexOf('**The standing stop rule.**'), 'the pause-file step comes after a stack-fix rule')
  // The pause file is the one file delete outside the tagged list; it is named, like the webhook undo.
  assert.match(flat(subsection(act(), 'The deletes this skill can do')), /The watchdog pause file in "Stack fixes" is not on it either: the run deletes only the pause file that it created, and that file is no user data\./)
  assert.match(flat(section('Step 3')), /If memory records a watchdog for the VPN project, read the last 50 lines of its log as a read-only health input/)
  assert.match(flat(section('Step 7')), /If Step 3 read a watchdog log, give each restart, recreate, or stale pause file that it shows since the last audit/)
  // Guard: no text may claim that nothing heals the stack (none did before this change).
  assert.doesNotMatch(skill, /nothing (heals|restarts|repairs)|no (watchdog|auto-?heal)/i)
})


// --- Tester pass on PR #111: stranding paths and cross-skill rules -------------
//
// Measured on Docker Desktop with Compose v5.7.1 (an owner service plus two
// `network_mode: service:owner` dependents): `docker restart` of the owner, and
// `docker start` of a killed owner, each give the owner a new network namespace
// while every running dependent stays in the old one (`/proc/1/ns/net` inode
// unchanged), and the dependent's `NetworkMode` still reads
// `container:<current owner ID>`. So a `NetworkMode` read cannot see this strand.
// A `--no-deps` recreate of the owner leaves each running dependent on
// `container:<old ID>`. These tests check the text; they do not prove the
// commands on the NAS, whose Compose version may differ.

const ladderStep = (n) => {
  const raw = rawBullet(stackFixes(), 'VPN ladder.')
  const m = raw.match(new RegExp(`^\\s+${n}\\. ([^\\n]*)`, 'm'))
  assert.ok(m, `the VPN ladder has no step ${n}`)
  return m[1]
}

// DEFECT PROOF. Ladder step 2 starts a crashed Gluetun in place (`docker start`).
// That strands each running dependent exactly as the `docker restart` that step 4
// now bans ("each strands a running dependent"). Ladder step 1 stops only
// qBittorrent, so a running SABnzbd is in the dead namespace after step 2. If the
// Gluetun-side check then passes, "Steps 2 to 4 run only while the Gluetun-side
// check still fails" skips step 4, and step 5 checks only dependents that step 4
// recreated, so nothing reattaches or rechecks SABnzbd in this run. Invariant: the
// ladder handles every running dependent around its in-place Gluetun start (stop
// it first, or recreate it after), not only qBittorrent.
test('ladder step 1 or step 2 handles each running dependent around the in-place Gluetun start, not only qBittorrent', () => {
  const s1 = ladderStep(1)
  const s2 = ladderStep(2)
  // Retargeted in gate round 1, as the message below asks: the in-place `docker start` is gone; a crashed
  // Gluetun now starts in the one `up` of step 4 with each dependent that is not stopped on purpose.
  // Retargeted again in gate round 2: step 2 starts nothing; a crashed Gluetun goes straight to step 4's one `up`.
  assert.match(s2, /Gluetun crashed: do not start it here\. Skip step 3, record cannot evaluate for the server-list refresh, and go straight to step 4\. Its one `up` starts Gluetun together with each dependent that is not stopped on purpose/, 'the in-place start moved; retarget this test')
  assert.doesNotMatch(s2, /\(`docker start`\)/, 'ladder step 2 still starts Gluetun in place')
  assert.match(`${s1} ${s2}`, /dependent|SABnzbd/,
    'ladder steps 1-2 name only qBittorrent: a running SABnzbd is stranded by the step 2 `docker start`, ' +
    'and step 4 (the only recreate) is skipped once the Gluetun-side check passes')
})

// DEFECT PROOF. Step 1 says "Judge the route of each dependent with these three
// names", but the one paragraph for a dependent attached to a Gluetun that no
// longer exists (the state that a `--no-deps` recreate of Gluetun leaves behind)
// still names only qBittorrent. For SABnzbd in that state the skill states no
// result and no action. Invariant: every dependent's route has a defined outcome.
test('the gone-Gluetun paragraph in Step 1 covers each dependent, not only qBittorrent', () => {
  const s1 = flat(section('Step 1'))
  const p = (s1.match(/If `NetworkMode` is `container:<ID>` of a container that no longer exists[^]*?(?=If the leak check cannot be evaluated)/) ?? [''])[0]
  assert.ok(p, 'Step 1 has no paragraph for a NetworkMode that points at a gone container')
  assert.match(p, /dependent|SABnzbd/, `the gone-Gluetun rule names only qBittorrent: ${p.slice(0, 120)}`)
})

// Promoted from a todo in gate round 1.
test('a running SABnzbd attached to a gone or restarted Gluetun has a reattach path, as qBittorrent has through the VPN tunnel row', () => {
  // The VPN ladder used to start only on the VPN leak row (cannot evaluate here), the
  // VPN tunnel row (reads only qBittorrent), or a stopped Gluetun. A stranded
  // SABnzbd with a healthy Gluetun and qBittorrent triggered none of them.
  assert.match(flat(stackFix('VPN ladder.')), /Use it when[^.]*(dependent|SABnzbd)/)
})

// Promoted from a todo in gate round 1.
test('ladder step 5 says what a fault or cannot evaluate (not a Leak) in a recreated dependent\'s check does to the ladder and to step 6', () => {
  // Step 5 used to name only the Leak case. Step 7 says "the ladder fails only when step 5
  // fails", so it is open whether a SABnzbd fault fails the ladder and keeps
  // qBittorrent stopped, and whether a SABnzbd left Unproven keeps running.
  const s5 = ladderStep(5)
  assert.match(s5, /dependent-side check[^.]*(fault|cannot evaluate)/)
})

// Regression pins: the skill says "The watchdog uses the same rule", and
// update-homelab updates the same namespace group. If one skill changes the
// stopped-on-purpose test or the stale pause-file age and the other does not,
// one tool starts a dependent that the other kept stopped.
const homelab = readFileSync(new URL('../../dot_claude/skills/update-homelab/SKILL.md', import.meta.url), 'utf8')

test('both skills define "stopped on purpose" with the same exit codes and the same State.Error condition', () => {
  const am = flat(ladderStep(4))
  const uh = flat(homelab)
  assert.match(am, /`exited` with an `ExitCode` of 0, 137, or 143 and an empty `State\.Error`/)
  assert.match(uh, /its status is `exited`, its exit code is 0, 137, or 143, and its `State\.Error` is empty/)
  const codes = (s) => (s.match(/(?:ExitCode` of|exit code is) ([\d, or]+)/) ?? ['', ''])[1].match(/\d+/g)
  assert.deepEqual(codes(am), codes(uh))
  // The audit's crash test for Gluetun uses the same three codes.
  assert.match(ladderStep(2), /If the code is not 0, 137, or 143, Gluetun crashed/)
})

test('both skills give the same watchdog pause-file rule: create before the first write, delete on every exit path, stale after 6 hours', () => {
  const am = flat(stackFixes())
  const uh = flat(homelab)
  for (const t of ['on every exit path. Report a pause file you could not create or delete.', 'The watchdog treats a pause file older than 6 hours as stale and mails an error.']) {
    assert.ok(am.includes(t), `audit-media lacks "${t}"`)
    assert.ok(uh.includes(t), `update-homelab lacks "${t}"`)
  }
})

test('no Gluetun start or recreate outside ladder step 2 leaves out the dependents: every Gluetun `up` names them, and no `docker restart` is left', () => {
  assert.doesNotMatch(skill, /docker restart[^`]*`?[^.]*Gluetun|Gluetun[^.]*\(`docker restart`\)/)
  let ups = 0
  let stopped = 0
  for (const m of skill.matchAll(/`docker compose[^`]*<gluetun service>[^`]*`/g)) {
    // Gate round 1: under the design rule, the procedure's stopped recreate of one
    // dependent names Gluetun too. It starts no container, and a config-hash compare
    // makes sure that it cannot recreate Gluetun; it is pinned on its own below.
    // Gate round 2: step b's dry run of the same call is counted with it.
    if (/ up (--dry-run )?--no-start /.test(m[0])) { stopped++; continue }
    ups++
    assert.match(m[0], /<gluetun service> <each such dependent service>`$/, `a Gluetun up that does not name its dependents: ${m[0]}`)
  }
  assert.equal(ups, 2, `${ups} Gluetun ups found, not 2 (ladder step 4 and probe step 4)`)
  assert.equal(stopped, 2, `${stopped} stopped recreates (with the dry run) that name Gluetun, not 2 (procedure step b)`)
  assert.match(procedure(), /If the dry run fails, its output cannot be read, or it names a Recreate, Create, or Start for the Gluetun container, do not recreate/)
  // The pitfall that explains why stays true: restart applies no compose change.
  assert.match(skill, /`docker restart` does not apply a change in the compose file or the `\.env` file/)
})

// --- Gate round 1: one rule for every compose call on the Gluetun namespace ----
//
// The ruling: every compose call that creates, recreates, or starts a member of
// the Gluetun namespace names the Gluetun service in the same call and never uses
// `--no-deps`. Measured with Compose 2.20.1 (the NAS version) in a scratch project
// with an owner service and two `network_mode: service:owner` dependents:
// `up --no-start --no-deps <dependent>` after an owner recreate leaves
// `NetworkMode` as `service:owner`, and the dependent cannot start;
// `up --no-start --pull never owner <dependent>` with an unchanged owner recreates
// only the dependent, on `container:<current owner ID>`, and a running dependent
// keeps its start time; with a changed owner config, the same call recreates the
// owner and leaves it `created`, so step b first compares the config hash;
// `up -d --force-recreate owner <dependent>` reattaches a dependent that runs on a
// gone or killed owner; a plain `up -d` of an owner that was only stopped starts
// it in place, and each running dependent stays in the old namespace while its
// `NetworkMode` still reads the current owner ID. A pass proves only that the
// skill text states these rules. It does not prove the commands on the NAS.

test('design rule: every compose call on a Gluetun dependent, in either skill, names the Gluetun service and never uses --no-deps', () => {
  const dep = /<(?:dependent|dependent service|each such dependent service|each dependent service|qbittorrent service|sabnzbd service)>/
  let seen = 0
  for (const [name, text] of [['audit-media', skill], ['update-homelab', homelab]]) {
    for (const m of text.matchAll(/`([^`\n]*\bup\b[^`\n]*)`( fails\b)?/g)) {
      // A warning example ("`up -d --no-deps <dependent>` fails with ...") prescribes nothing.
      if (!dep.test(m[1]) || m[2]) continue
      seen++
      assert.match(m[1], /<(?:gluetun|owner) service>/, `${name}: a compose call on a dependent does not name the Gluetun service: ${m[1]}`)
      assert.doesNotMatch(m[1], /--no-deps/, `${name}: a compose call on a dependent uses --no-deps: ${m[1]}`)
    }
  }
  assert.ok(seen >= 6, `only ${seen} compose calls on a dependent found; the scan is not seeing them`)
})

// Updated in gate round 2: the config-hash compare is replaced by a dry run of the same `up`.
test('procedure step b: a dry run of the same up first, then one stopped recreate that names Gluetun, with no --no-deps', () => {
  const p = flat(procedure())
  inOrder(p, ['If not, first run the same recreate as a dry run', '`docker compose -p <project> -f <files> up --dry-run --no-start --pull never <gluetun service> <dependent service>`',
    'If the dry run names no Recreate, Create, or Start for the Gluetun container, recreate the dependent stopped',
    '`docker compose -p <project> -f <files> up --no-start --pull never <gluetun service> <dependent service>`'], 'procedure step b')
  assert.match(p, /If the dry run fails, its output cannot be read, or it names a Recreate, Create, or Start for the Gluetun container, do not recreate: the real `up` would recreate Gluetun and leave it created but not running, which strands each running dependent\. A changed Gluetun config and a moved Gluetun image tag both show here\. Keep the dependent stopped, keep the marker open, put it under "Needs your decision" as a compose routing fault, and end the procedure\. The outcome is "not started"/)
  assert.doesNotMatch(p, /Gluetun stays as it is/)
  assert.match(p, /Because the dry run named no change to Gluetun, this `up` leaves Gluetun as it is\. Never add `--no-deps` here: on Compose 2\.20\.1 it leaves `NetworkMode` as `service:<gluetun service>`, and the dependent cannot start/)
  assert.match(hardLimit('Outside the stack, and host-level changes.'), /Every compose call that creates, recreates, or starts a dependent also names the Gluetun service, and never uses `--no-deps`/)
})

test('a running dependent on a gone or other container starts the ladder, and steps 2 to 4 run for it; step 1 says why SABnzbd keeps running', () => {
  const l = flat(stackFix('VPN ladder.'))
  assert.match(l, /or when a running dependent's `NetworkMode` points at a container that is not the current Gluetun, or at a gone container, or when a running dependent is stranded in an old namespace/)
  assert.match(l, /Steps 2 to 4 run only while the Gluetun-side check still fails, or while a running dependent's `NetworkMode` is not `container:<current Gluetun ID>`, or while a running dependent is stranded\./)
  assert.match(ladderStep(1), /This step does not stop SABnzbd: the `up` of step 4 recreates a running SABnzbd together with Gluetun, and step 5 checks it\./)
  assert.match(ladderStep(2), /A running dependent is stuck in the namespace of the crashed Gluetun, and that `up` recreates it\./)
  assert.match(flat(section('Known pitfalls')), /A dependent \(qBittorrent or SABnzbd\) that is attached to a Gluetun container that no longer exists is offline\. That is not a leak\. A running one starts the VPN ladder, which reattaches it\./)
  assert.doesNotMatch(skill, /qBittorrent is offline|A qBittorrent that is attached to a Gluetun/)
})

test('kill-switch probe: leak wins over unproven, and unproven wins over pass, stated once in the result list', () => {
  const k = killSwitch()
  assert.match(k, /The probe gives one result, and prints only that result\. Leak wins over unproven, and unproven wins over pass: - \*\*pass:\*\*/)
  assert.match(k, /\*\*leak:\*\* a bound read gives an IP, in IPv4 or in IPv6\. The address does not matter: each exit outside the tunnel is a leak, even when the tunnel read gives no IP\./)
  assert.equal((skill.match(/(?:Leak|leak|unproven|Unproven) wins over/g) ?? []).length, 2, 'the precedence is stated more than once, or not at all')
})

test('kill-switch probe: a bind failure is "cannot run", never "no IP"; names drop the @ifN suffix; every interface read forces the interface', () => {
  const k = killSwitch()
  assert.match(k, /The `if!` form makes curl bind to the interface itself, so it cannot fall back to a bind of only a source address\./)
  assert.match(k, /A bound read gives no IP only when each try bound the interface and then timed out or could not connect \(curl exit 28 or 7\)\. If curl could not bind the interface \(exit 45, or any other local or bind error\), or a try ends in any other miss, that bound read cannot run\./)
  assert.match(k, /`ip -o link show` with the `@ifN` suffix removed/)
  assert.doesNotMatch(k, /\(`ip -o link show`, or `\/sys\/class\/net` if `ip` is missing\)/)
  const binds = [...skill.matchAll(/`curl [^`]*--interface[^`]*`/g)].map((m) => m[0])
  assert.equal(binds.length, 3, `${binds.length} interface-bound curl forms, not 3`)
  for (const b of binds) assert.match(b, /--interface 'if!</, `a bound read can fall back to a source-address bind: ${b}`)
})

test('ladder step 5 states each outcome of the dependent-side check after the up, and none blocks step 6 for another dependent', () => {
  const s5 = flat(ladderStep(5))
  assert.match(s5, /each dependent that the `up` of step 4 recreated/)
  for (const t of ['On a Leak, the standing stop rule applies.', 'On a fault that is not a Leak, stop the dependent (`docker stop`) and open its marker: the ladder fails.',
    'On cannot evaluate, stop the dependent (`docker stop`), open its marker, and report it: the ladder does not fail.',
    'A dependent that this check stopped stays stopped in this run, and step 6 skips it.',
    'These results do not block step 6 for the other dependents: step 6 needs only the Gluetun-side check to pass.']) {
    assert.ok(s5.includes(t), `ladder step 5 lacks "${t}"`)
  }
  assert.match(flat(stackFixes()), /It stops a dependent only in step c of "Start a Gluetun dependent safely" and in ladder step 5\./)
  assert.match(defOf('Unproven:'), /step c of "Start a Gluetun dependent safely" and ladder step 5 undo a start that ends Unproven\. Otherwise it stops no running dependent/)
})

// Updated in gate round 2: step 4's text now matches the qBittorrent marker rule (only a crashed SABnzbd goes in).
test('a crashed SABnzbd goes into the Gluetun up; a crashed qBittorrent returns through the procedure; only a dependent stopped on purpose with no marker stays out, everywhere', () => {
  assert.doesNotMatch(skill, /stopped with no open marker|If it is stopped and no open marker exists|A dependent that crashed/)
  assert.match(ladderStep(4), /A crashed SABnzbd \(stopped, but not on purpose\) goes into this `up`, and step 5 checks it\. qBittorrent is never in this `up`/)
  // qBittorrent is never in that `up`: a crashed one gets a marker in step 1 and returns through the procedure.
  assert.match(ladderStep(1), /unless it crashed \(it is stopped, but not on purpose, as step 4 defines it\) and no open marker exists: then write the marker/)
})

// --- Gate round 1, live read: the probe form on the real dependents -----------
//
// Read-only run inside qBittorrent and SABnzbd (curl 8.23.0, musl):
// `/sys/class/net` lists `bonding_masters`, a plain file with no `ifindex`, and
// `curl --interface 'if!bonding_masters'` exits 45, so a plain listing made the
// probe unproven on every run. `-6` reads against an echo service with no AAAA
// record exit 6 (could not resolve), also on the tunnel; against a service with
// AAAA they exit 7 on `eth0`. So exit 6 on a `-6` read says nothing about the
// interface. A pass proves only that the skill text states these rules.

test('kill-switch probe: only /sys/class/net entries with an ifindex file are interfaces', () => {
  const k = killSwitch()
  assert.match(k, /only each entry that has an `ifindex` file \(`\/sys\/class\/net\/<name>\/ifindex` exists\): `bonding_masters` is a plain file, not an interface\./)
  assert.doesNotMatch(k, /each entry that is a folder/)
})

test('kill-switch probe: exit 6 on a -6 read moves to an echo service with IPv6 and never makes the probe unproven; on a -4 read it stays "cannot run"', () => {
  const k = killSwitch()
  assert.match(k, /On a `-4` read, exit 6 \(could not resolve the host\) is such a miss\./)
  assert.match(k, /On a `-6` read, exit 6 means that the echo service has no IPv6 address, so that try is not a `-6` read: try another recorded echo service that has one\./)
  assert.match(k, /If no recorded echo service resolves in IPv6, the `-6` reads count toward neither pass nor unproven\./)
  assert.match(k, /A `-6` read that gives an IP on an interface that is not the tunnel is still a leak\./)
  // The IPv4 side stays fail-closed: the bind and miss rule still makes the read "cannot run".
  assert.ok(k.indexOf('that bound read cannot run') < k.indexOf('On a `-4` read, exit 6'), 'the exit-6 rule does not follow the bind rule that it refines')
})

// --- Gate round 2: the rework against Compose 2.20.1 ---------------------------
//
// Measured by the gate-round-2 tester in a docker:dind scratch project with the
// Compose v2.20.1 plugin (an owner service and two `network_mode: service:owner`
// dependents, busybox images). Nothing touched the NAS.
//   E1. `docker compose config --hash` with no value exits 16: "flag needs an
//       argument: --hash". `config --hash owner` and `config --hash=owner` print
//       "owner <hash>", and that hash equals the `com.docker.compose.config-hash`
//       label of an unchanged owner.
//   E9. With an unchanged owner config but its image tag moved to another image,
//       the label and `config --hash owner` are EQUAL, yet
//       `up --no-start --pull never owner <dependent>` recreates the owner and
//       leaves it `created` (not running); a running dependent keeps
//       `container:<old owner ID>` and loses eth0. `up --dry-run` with the same
//       arguments prints "Container <owner> Recreate" first.
//   E4/E6b. An owner that is started in place (a plain `up -d` of a stopped,
//       unchanged owner, or the Docker restart policy after a crash) gets a new
//       network namespace. Each running dependent keeps the old one (no eth0),
//       while its `NetworkMode` still reads `container:<current owner ID>`.
// A pass proves only that the skill text handles these facts.

// DEFECT PROOF. Procedure step b runs `config --hash` with no service name. On
// Compose 2.20.1 that form exits 16 (E1), so under the step's own fail-closed
// rule ("one cannot be read") the stopped recreate never runs, and a dependent on
// a gone Gluetun can never come back through the procedure. Invariant: every
// `config --hash` command in the skill passes the flag its required value.
// Updated in gate round 2, as the bdfl ruled: the config hash is gone from step b
// (it misses a moved image, E9), so the skill has no `config --hash` at all, bare
// or with a value; the dry run of the same `up` replaces it.
test('no `config --hash` is left in either skill: the flag needs a value on Compose 2.20.1, and the hash misses a moved image', () => {
  for (const [name, text] of [['audit-media', skill], ['update-homelab', homelab]]) {
    assert.doesNotMatch(text, /config --hash|config-hash/, `${name} still uses the config hash`)
  }
  assert.match(flat(procedure()), /`docker compose -p <project> -f <files> up --dry-run --no-start --pull never <gluetun service> <dependent service>`/)
})

// DEFECT PROOF. Procedure step b says that the config-hash compare makes sure
// that "the recreate cannot touch Gluetun". E9 shows equal hashes while the same
// `up` still recreates Gluetun and leaves it created but not running: a moved
// image tag is not in the config hash. Invariant: the gate before the stopped
// recreate also covers the image (for example the running Gluetun's image ID
// against the configured image), or asks compose itself (`up --dry-run`).
test('procedure step b: the gate before the stopped recreate also catches a moved Gluetun image, not only a config change', () => {
  const p = flat(procedure())
  // Updated in gate round 2: the gate is the dry run of the same `up`, and it must name the image case.
  const gate = p.slice(p.indexOf('If not, first run the same recreate as a dry run'), p.indexOf('If the dry run names no Recreate'))
  assert.ok(gate.length > 0, 'the step b gate moved; retarget this test')
  assert.match(gate, /`docker compose -p <project> -f <files> up --dry-run --no-start --pull never <gluetun service> <dependent service>`/)
  assert.match(gate, /names a Recreate, Create, or Start for the Gluetun container, do not recreate/)
  assert.match(gate, /A changed Gluetun config and a moved Gluetun image tag both show here\./,
    'the step b gate does not cover a moved image tag; a moved tag still recreates Gluetun and leaves it created, not running')
})

// DEFECT PROOF. Rework 62fe02a moved the start of a crashed Gluetun from ladder
// step 2 into the `up` of step 4. Ladder step 3 still runs the updater "inside the
// running Gluetun container" (`docker exec`), and on the crash path nothing runs
// Gluetun between step 2 and step 4. Invariant: step 3 says what it does when
// step 2 left Gluetun stopped (or the order makes Gluetun run first).
test('ladder step 3 handles the crash path, where step 2 no longer starts Gluetun before the `docker exec` refresh', () => {
  const s2 = ladderStep(2)
  const s3 = ladderStep(3)
  if (/\(`docker start`\)/.test(s2)) return // Gluetun runs again before step 3: nothing to handle.
  assert.match(s3, /stopped|not running|crash|step 2/i,
    'ladder step 3 execs into "the running Gluetun container", but on the crash path Gluetun stays stopped until step 4')
})

// PROPOSED CONTRACT (E4/E6b). An in-place start of Gluetun (its restart policy
// after a crash, or any `docker start`) leaves each running dependent in the old
// network namespace while `NetworkMode` still reads the current Gluetun ID. The
// ladder trigger and the `NetworkMode` part of Safe compare only that ID. A
// stranded qBittorrent still reaches the ladder through the catch-all route fault
// of the VPN tunnel row, but a stranded SABnzbd with qBittorrent stopped on purpose
// gives only cannot evaluate (probe unproven), and nothing starts the ladder. One
// fix: compare the network namespace (`readlink /proc/1/ns/net` in Gluetun and in
// the dependent) or the start times (a dependent that started before the latest
// Gluetun start is stranded), and let that start the ladder.
// Promoted from a todo in gate round 2.
test('a running dependent left in an old Gluetun namespace by an in-place Gluetun start starts the VPN ladder', () => {
  const l = flat(stackFix('VPN ladder.'))
  assert.match(l, /Use it when[^.]*(ns\/net|namespace|StartedAt|started before)/)
})

// --- Gate round 2: the two class rules ----------------------------------------
//
// Rule 1: a recreate that must not touch Gluetun is gated on a dry run of the
// same call. Rule 2: a dependent's route is judged on its namespace, not only on
// the container ID in `NetworkMode`. Measured with Compose 2.20.1 in docker:dind
// (owner plus two `service:owner` dependents): the dry run of
// `up --no-start --pull never owner a` printed `Container p-owner-1  Running` for
// an equal config and image, and `Container p-owner-1  Recreate` for a changed
// config and for a moved image tag, and it changed nothing. After a
// `docker restart` of the owner, a running dependent kept `NetworkMode` on the
// current owner ID, sat in the old namespace, and had a `.State.StartedAt` earlier
// than the owner's; ladder step 4's force-recreate fixed it. A pass proves only
// that the skill text states these rules.

test('Safe needs a dependent that is not stranded: a StartedAt earlier than Gluetun\'s means an old namespace, read with docker inspect', () => {
  const safe = defOf('Safe:')
  assert.match(safe, /`NetworkMode` is `container:<current Gluetun ID>`, and the dependent is not stranded: a running dependent whose `\.State\.StartedAt` is earlier than Gluetun's `\.State\.StartedAt` is stranded in an old namespace, even when its `NetworkMode` names the current Gluetun ID\. Compare the two values as times, not as text\./)
  assert.match(step1Flat(), /Read the `\.State\.StartedAt` of each running dependent and of Gluetun the same way \(`docker inspect --format '\{\{\.State\.StartedAt\}\}'`\)\./)
})

test('ladder step 3 is skipped on the crash path, and step 2 runs no up of its own', () => {
  assert.match(ladderStep(3), /^If step 2 found that Gluetun crashed, skip this step: Gluetun is stopped until step 4\. Otherwise, refresh the server list/)
  assert.doesNotMatch(ladderStep(2), /`docker (start|compose)[^`]*`/)
  assert.doesNotMatch(flat(stackFix('VPN ladder.')), /the `up` of step 2/)
})

// --- Gate round 3 (tester): structural invariants behind the two class rules ---
//
// Measured with Compose 2.20.1 in docker:dind, in the NAS shape (owner with a
// healthcheck and `restart: unless-stopped`, two `service:owner` dependents with
// `depends_on: {owner: {condition: service_healthy}}`): the dry run of
// `up --no-start --pull never owner a` printed `Container p-owner-1  Running`
// for an unchanged owner (healthy, unhealthy, or with `a` gone), `Recreate` for
// a moved owner tag, and changed nothing; the real `up --no-start` never waited
// on the health condition. A restart-policy restart of the owner after a crash
// (exit 3) kept its ID, left a running dependent on `container:<current ID>` in
// an old namespace with only `lo` and tunnel stubs, and with a `StartedAt`
// earlier than the owner's. These tests pin the text shape, not the engine.

// The gate is only as good as its likeness to the real call: a dry run of a
// different `up` (other services, other flags) predicts nothing about this one.
test('procedure step b: the dry run is the real stopped recreate with only --dry-run added, and it comes first', () => {
  const p = flat(procedure())
  const ups = [...p.matchAll(/`(docker compose [^`]* up [^`]*)`/g)].map((m) => m[1])
  const dry = ups.filter((c) => c.includes('--dry-run'))
  const real = ups.filter((c) => !c.includes('--dry-run'))
  assert.equal(dry.length, 1, `procedure step b has ${dry.length} dry-run ups, not 1: ${dry}`)
  assert.equal(real.length, 1, `procedure step b has ${real.length} real ups, not 1: ${real}`)
  assert.equal(dry[0].replace(/ --dry-run(?= )/, ''), real[0], 'the dry run is not the same `up` as the stopped recreate it gates')
  assert.ok(p.indexOf(dry[0]) < p.indexOf(real[0]), 'the stopped recreate comes before its dry run')
  assert.match(real[0], /--no-start/, 'the gated recreate starts containers; the gate covers only a stopped recreate')
})

// The stranded rule must be readable without `docker exec`: a stranded
// namespace may have no route, and a crashed Gluetun cannot be exec'd.
test('every .State.StartedAt read is a docker inspect, so the stranded rule needs no exec', () => {
  const spans = [...skill.matchAll(/`[^`\n]*State\.StartedAt[^`\n]*`/g)].map((m) => m[0])
  const reads = spans.filter((s) => /docker/.test(s))
  assert.ok(reads.length >= 2, `only ${reads.length} StartedAt read commands found; the scan is not seeing them`)
  for (const r of reads) assert.match(r, /^`docker inspect --format '\{\{\.State\.StartedAt\}\}'`$/, `a StartedAt read that is not a plain docker inspect: ${r}`)
})

// One definition: the ladder trigger reuses Safe's "stranded" instead of a
// second, drifting copy of the rule.
test('"stranded" is defined once, in Safe, and the ladder points at that definition', () => {
  const defs = [...skill.matchAll(/`\.State\.StartedAt` is earlier than/g)]
  assert.equal(defs.length, 1, `${defs.length} statements of the stranded compare, not 1`)
  assert.match(defOf('Safe:'), /a running dependent whose `\.State\.StartedAt` is earlier than Gluetun's `\.State\.StartedAt` is stranded in an old namespace/)
  const l = flat(stackFix('VPN ladder.'))
  assert.match(l, /stranded in an old namespace \(as Safe in Step 1 defines it, from `\.State\.StartedAt`\)/)
  assert.doesNotMatch(l, /StartedAt` is earlier than/, 'the ladder restates the stranded rule instead of pointing at Safe')
})

// Why "as times, not as text" matters: Docker writes StartedAt in RFC 3339 with
// trailing fraction zeros trimmed (observed: `22:18:16.17535867Z`, 8 digits), so
// a text compare can call a later dependent earlier and fire a false strand.
test('the stranded compare is by time: a trimmed-fraction pair where text order is wrong', () => {
  assert.match(defOf('Safe:'), /Compare the two values as times, not as text\./)
  const gluetun = '2026-12-02T22:18:07.1Z'
  const dependent = '2026-12-02T22:18:07.15Z'
  assert.ok(dependent < gluetun, 'text order: the dependent sorts first')
  assert.ok(Date.parse(dependent) > Date.parse(gluetun), 'time order: the dependent started later, so it is not stranded')
})

// PROPOSED CONTRACT (not a defect proof): on the NAS, both dependents have
// `depends_on: gluetun: condition: service_healthy`. On Compose 2.20.1 an
// `up -d --force-recreate` whose owner turns unhealthy exits 1 ("dependency
// failed to start: container p-owner-1 is unhealthy") and leaves each named
// dependent `created`, not running. Ladder step 4 states no outcome for a
// failed `up`; step 5 then reads a created dependent as a fault and keeps it
// stopped for the run even when the tunnel recovers. One way: say that a
// non-zero exit of the step 4 `up` is read through step 5 as usual, and that a
// dependent the `up` left `created` gets a marker so step 6 can start it.
test('PROPOSED CONTRACT: ladder step 4 states the outcome when its up exits non-zero and leaves a dependent created', { todo: true }, () => {
  assert.match(ladderStep(4), /exits? (non-zero|with a code that is not 0)|`created`/)
})
