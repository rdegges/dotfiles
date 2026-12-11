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
// every fix before "done". A download replaces a movie or episode file only
// when it is an upgrade (same or higher quality, no lost track, and higher
// quality or an added track), an episode proves its series by a unique title
// or a runtime pattern, and only a check proven to fail blocklists. An import
// that regressed a file is undone from the recycle bin by the item ID in its
// history record, its release is blocklisted, and each regression reason maps
// to one block action: an append to an existing guard profile or custom-format
// condition, or one new guard profile on an unused tag, the only config writes
// that "Policy and taste" allows. Every rollback runs one recycle-bin restore
// that renames the old file before any delete. A queue-fix check that lacks a
// Step 3 value writes nothing, and the routing rule sends a temporary gap to a
// deferral, an absent input to its own rule, and a setup gap to one report, so
// that a changed rule asks the user only about what no rule covers. A standing answer
// lifts the Infuse stop only for the classes it names. The stack health checks each have three outcomes
// (pass, fault, cannot evaluate, never counted as a pass); the start
// procedure of a Gluetun dependent, seed removal, usenet-first write-back, the
// starvation restart, and the webhook restore each state their order, their
// conditions, and their rollback; every restart and start is on one closed
// list, every recreate pulls no image, and the skill never starts, restarts,
// or recreates Gluetun (the watchdog owns its recovery). "Usenet recovery" only probes
// and decides: its probe contract, classes, and asked-once rule are stated, it reads the
// Gluetun control server only at `/v1/publicip/ip` with the key in `X-API-Key`, and it
// prints only allow-listed fields. With ffmpeg and mkvtoolnix installed, it also proves the
// skill's selector rule (mkvpropedit track:N = ffprobe stream index + 1) on a
// real MKV with a font attachment, and the track-tag pitfall on a real MKV: a
// per-track LANGUAGE=und tag overrides the header language in ffprobe, and
// mkvpropedit --tags track:N: removes it and keeps the global tags; on an
// mkvmerge-muxed file, --set language alone does not fix it, and the removal
// touches only that track (its statistics tags go with it). No step anywhere
// calls a SABnzbd write mode, and the Steps 1-4 config read is the two misc keys or
// the filtered server list. A pass proves only that the text states these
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
    const probe = readFileSync(new URL('../../dot_claude/skills/audit-media/nntp_greeting_probe.py', import.meta.url), 'utf8')
    // Report the line number in the hosts file, not the name, so logs stay clean.
    assert.deepEqual(hostNameHits(entries, [['SKILL.md', skill], ['test file', self], ['nntp_greeting_probe.py', probe]]), [])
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
  // Updated for the regressed-upgrade blocklist: only that bullet marks a release failed, and it names its tag and the loop limit.
  // The pattern also catches "mark the release ... as failed", so the exemption cannot leak to another bullet.
  const MARK = /\/history\/failed|mark(ed|s)?\b[^.]*\bas failed|mark(ed|s)? (it |the grab )?(as )?failed/i
  const regressed = fixes.filter((b) => b.startsWith('**Regressed upgrade.**'))
  assert.equal(regressed.length, 1, 'no single "Regressed upgrade" bullet in Queue fixes')
  assert.match(regressed[0], /Mark the release that caused the regression as failed through the Sonarr or Radarr history \(`\/history\/failed`\)\. This blocklists it\./)
  // Updated for the shared restore: the bullet names its tag as the delete tag of "Restore from the recycle bin".
  assert.match(regressed[0], /with the delete tag `regressed-upgrade`/)
  assert.match(regressed[0], /"A fix that failed two times" in "Hard limits" stops a loop/)
  for (const b of fixes.filter((x) => !x.startsWith('**Regressed upgrade.**'))) assert.doesNotMatch(b, MARK, b)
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
  // Exactly two shapes: one of the two misc keys, or the server section with
  // nothing after it (a second keyword or section widens the read).
  const shapes = new Set()
  for (const m of early.matchAll(/mode=get_config/g)) {
    const shape = early.slice(m.index + m[0].length).match(/^&section=(misc&keyword=(complete_dir|download_dir)|servers)(?![\w&=])/)
    assert.ok(shape, 'a mode=get_config call is not one of the misc keys complete_dir and download_dir, or section=servers')
    shapes.add(shape[1] === 'servers' ? 'servers' : 'misc')
  }
  assert.deepEqual([...shapes].sort(), ['misc', 'servers'])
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

// Updated for the `regressed-upgrade` delete (the new file of a regressed upgrade).
const DELETE_TAGS = ['replaced', 'upgraded', 'regressed-upgrade', 'rule-b', 'queue-removal', 'not-wanted', 'download-leftover',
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
  // Updated for the routing rule: a failed condition is routed by its class, not always sent to the user.
  assert.match(a, /If a condition fails, do all other work first\. Then route the item by the routing rule\./)
})

test('resume-point rule: active sessions, a failed read, Infuse over SMB; Step 3 reads it; renames, MP4s, and series folders obey it', () => {
  const a = flat(act())
  // Updated for the better-copy rule: an upgrade obeys the resume-point rule like a rename, move, or remux.
  assert.match(a, /Rename, move, remux, or upgrade an item only when no Jellyfin user has a resume point on it and no current session plays it/)
  assert.match(a, /A failed read counts as a resume point/)
  assert.match(a, /If Infuse reads the library over SMB, put each rename, move, remux, and upgrade under "Needs your decision"/)
  assert.match(a, /played status of a renamed, moved, or upgraded item can reset/)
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

// Updated for the `upgraded` delete (the better copy of a movie): the list grew from eleven to twelve tags.
// Updated for the `regressed-upgrade` delete: the list grew from twelve to thirteen tags.
test('closed delete list: exactly the thirteen tags, and any other delete goes to the user', () => {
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
  // Updated in gate round 3 (Design A): the port or preset probe is gone, so the skill edits no compose file.
  assert.match(host, /It edits no compose file and no `\.env` file: each such change is a decision for the user/)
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
  // Updated for the shared restore: the rollback runs the one "Restore from the recycle bin" procedure.
  assert.match(b, /If the replacement fails Step 6, run "Restore from the recycle bin" with the delete tag `failed-replacement`/)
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
  // Updated for the regressed upgrade: its restore and its block-action append each have a row.
  // Updated for the guard-profile create: the new profile and its tag have a row.
  assert.deepEqual(classes, ['Flag or tag edit', 'Rename or move', 'Manual Import', 'Unmanaged add', 'Jellyfin match apply', 'Seerr reset',
    'Orphans, broken sidecars, empty-folder files', 'Replacement', '`upgraded` replacement', '`regressed-upgrade` restore', 'Block-action append',
    'Guard profile create', 'Queue removal', '`rule-b` delete', '`seed-expired` removal', 'Standing answers'])
  assert.match(u, /\| `seed-expired` removal \|[^\n]*Label it a \*\*record\*\*, not undo data\./)
  // Updated in gate round 3 (Design A): the skill makes no compose or `.env` edit, so that undo row is gone.
  assert.doesNotMatch(u, /Compose or `\.env` edit/)
  assert.match(u, /\| `rule-b` delete \| Path, size, and the evidence\. Label it a \*\*record\*\*, not undo data\. \|/)
  // Updated for the shared restore: a replacement records the recycle-bin path of each sidecar too.
  // Updated for round 3: after a rollback, the undo data names the `.audit-<run id>` path after the rename in step a, for the file and each sidecar.
  assert.match(u, /\| Replacement \| Recycle-bin path \(after a rollback, the `\.audit-<run id>` path after the rename in step a\), the paths of both files, and the recycle-bin path of each sidecar \(after a rollback, its `\.audit-<run id>` path after the rename in step a\) \|/)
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

test('report: "Needs your decision" holds hard-limit and routed items; 0 to 3 is a target, not a cap', () => {
  const s7 = flat(section('Step 7'))
  // Updated for round 3: the bullet names what the routing rule sends there, not the act rule.
  assert.match(s7, /\*\*Needs your decision:\*\* the hard-limit items, and the items that the routing rule sends there: class \(c\) the first time, class \(d\), and class \(a\) after its 3-run escalation\. Account failures go first\./)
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
    // Tester (gate round 2): each ";"-separated reference must resolve. Before,
    // one resolving name passed the whole cell, so in a cell like
    // `"The only copy" (e); "Library fixes": X` a dangling X went unseen.
    for (const ref of cells[at].split(';').map((r) => r.trim())) {
      if (!anchors.some((a) => ref.includes(a))) dangling.push(`${cells[0]} -> "${ref}"`)
    }
  }
  assert.deepEqual(dangling, [], 'these "Ruled by" references resolve to no heading or rule in the skill')
})

// The "Ruled by" column is how an agent finds the conditions of a delete. A
// reference that resolves to a real rule that never uses the tag sends the
// agent to text that does not rule that delete. Each reference shape:
//   "The only copy" (x)  -> case (x) exists and names the tag
//   "Section": Title     -> the bold rule Title is inside Section and names the tag
//   "Section"            -> the section names the tag
test('every "Ruled by" reference of the delete list points at a rule that uses that tag', () => {
  const body = subsection(act(), 'The deletes this skill can do')
  const s5 = section('Step 5')
  const area = (name) => (name === 'The only copy' ? hardLimit('The only copy.') : subsection(s5, name))
  const bad = []
  for (const row of body.split('\n').filter((l) => l.startsWith('| `'))) {
    const cells = row.split('|').slice(1, -1).map((c) => c.trim())
    const tag = cells[0]
    for (const ref of cells[2].split(';').map((r) => r.trim())) {
      const m = ref.match(/^"([^"]+)"(?: \(([a-z])\)|: (.+))?$/)
      if (!m) { bad.push(`${tag}: unparsed reference "${ref}"`); continue }
      const [, name, letter, title] = m
      let text
      try { text = area(name) } catch { bad.push(`${tag}: "${name}" is no Step 5 subsection or "The only copy"`); continue }
      if (letter) {
        const c = flat(text).match(new RegExp(`\\(${letter}\\) ([^(]*)`))
        if (!c) bad.push(`${tag}: "${name}" has no case (${letter})`)
        else if (!c[1].includes(tag)) bad.push(`${tag}: case (${letter}) of "${name}" does not name ${tag}`)
      } else if (title) {
        const b = text.split(/^- /m).find((x) => x.startsWith(`**${title}.`) || x.startsWith(`**${title}:`))
        if (!b) bad.push(`${tag}: no bold rule "${title}" in "${name}"`)
        else if (!b.includes(tag)) bad.push(`${tag}: "${name}": ${title} does not name ${tag}`)
      } else if (!text.includes(tag)) bad.push(`${tag}: "${name}" does not name ${tag}`)
    }
  }
  assert.deepEqual(bad, [], 'these "Ruled by" references do not lead to a rule that uses the tag')
})

test('every tag on the closed delete list is used by a rule outside the list itself (no dead tags)', () => {
  const rules = [hardLimits(), section('Step 5')].join('\n')
  for (const t of DELETE_TAGS) assert.ok(rules.includes(`\`${t}\``), `the tag \`${t}\` is on the list, but no Hard limit or Step 5 rule uses it`)
})

test('Step 5 fix bullets take no hard-limit action: no restart, no re-encode, no monitoring turned on, no item removed or unmonitored', () => {
  assert.match(flat(hardLimits()), /^\s*Do these only after the user answers, and put each one under "Needs your decision"/)
  // Updated in gate round 3 (Design A): the one compose edit (the probe) is gone from the exceptions.
  // Updated for the `upgraded` delete: "The only copy" has three cases now, (a) to (c).
  // Updated for the regressed-upgrade block actions: the carve-out in "Policy and taste" is an exception too.
  // Updated for cases (d) `regressed-upgrade` and (e) `failed-replacement`: "The only copy" has five cases now.
  assert.match(flat(hardLimits()), /There are only these exceptions: the five delete cases in "The only copy", the API-key copy in "Money and credentials", the block actions in "Policy and taste", and the restarts and starts that "Restart any container" lists\. The skill/)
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
  // Updated: the paragraph covers each dependent.
  // Updated in gate round 3 (Design A): the watchdog reattaches a running one; the audit reports it.
  assert.match(s1, /If `NetworkMode` is `container:<ID>` of a container that no longer exists, or of a stopped container that is not Gluetun, the dependent is offline\. That is not a Leak, and the result is cannot evaluate\. Do not stop the dependent\. If the dependent runs, the watchdog reattaches it: report it, and do not fix it, as "Tunnel or route fault" in Step 5 says\. If it is stopped on purpose and no open marker exists, report it\. The audit does not start it/)
  // Updated in gate round 4: the rule names each dependent, not only qBittorrent.
  assert.match(s1, /If the leak check cannot be evaluated, do not stop a running dependent\. Hold the torrent actions as "Stack fixes" says, and put the item first in the report/)
  assert.match(flat(stackFixes()), /If the leak check gave cannot evaluate, hold the queue and seed torrent actions until the qBittorrent-side check passes\. Put the item first in the report\. The hold does not stop qBittorrent\./)
})

test('the qbittorrent-stopped-by-audit marker: written on each stop, closed with a start time, and in the report', () => {
  const marker = '`qbittorrent-stopped-by-audit`'
  assert.match(flat(section('Step 1')), /Write no file before Step 5, except the marker of the one early write/)
  assert.match(stackFix('Start a Gluetun dependent safely.'), /If the dependent-side check passes, keep the dependent running, and write the start time into the marker\. The outcome is "started"/)
  const earlier = stackFix('qBittorrent stopped by an earlier audit.')
  assert.ok(earlier.includes(`${marker} marker with no start time (an open marker). A marker that holds a start time no longer counts`))
  assert.match(earlier, /If qBittorrent is stopped, first read its start time/)
  // Updated in gate round 3 (Design A): a failed Gluetun-side check goes to "Tunnel or route fault", and
  // the standing stop rule (not a ladder repair step) is the stop that writes the marker.
  assert.match(earlier, /Otherwise, do the Gluetun-side check\. If it passes, run "Start a Gluetun dependent safely"\. If it fails, use "Tunnel or route fault"/)
  assert.doesNotMatch(earlier, /docker start/, 'the marker bullet starts qBittorrent itself')
  assert.ok(flat(stackFixes()).includes(`stop that dependent at once (\`docker stop\`) and open its marker: ${marker} for qBittorrent`))
  assert.ok(hardLimit('Restart any container.').includes(`The "Start a Gluetun dependent safely" procedure: the start of a dependent that has an open marker (${marker} or \`sabnzbd-stopped-by-audit\`), and the stopped recreate before that start`))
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

test('VPN tunnel row: Docker healthy proves nothing; the repeated server failure after the last recheck recommends a region change', () => {
  const r = stackHealthRows()['VPN tunnel']
  assert.match(r.pass, /^The Gluetun-side check and the qBittorrent-side check in "Stack fixes" pass \(the second reads from inside qBittorrent\), and `current_network_interface` is the tunnel interface/)
  assert.match(r.fault, /^A check is a fault, or `current_network_interface` is not the tunnel interface/)
  assert.match(r.cannot, /^A value cannot be read, or a check is cannot evaluate, and no condition is a fault/)
  assert.match(r.pass, /Docker "healthy" proves nothing/)
  // Updated in gate round 3 (Design A): the ladder is gone; the bounded recheck is the last word in a run.
  assert.match(r.fault, /If the Gluetun-side check is still a fault after the last recheck of "Tunnel or route fault" in "Stack fixes", and the Gluetun log shows the same failure for each server that Gluetun tried, recommend a region change under "Needs your decision"/)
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
  assert.match(r.pass, /No active server \(`serveractive`\) has a `servererror`, and no current server warning names a server\. Proves: at read time no server reports an error, and no server warning came since the last audit\. Does not prove: a working connection while SABnzbd was idle\./)
  assert.match(r.fault, /a current server warning names a server\. Classify it under "Classify a service failure"\. A connection fault then goes to "Usenet recovery" in "Stack fixes"\./)
  assert.match(r.cannot, /The status read fails/)
})

// --- Usenet recovery: the endpoint probe and the VPN exit location -------------
//
// These pin the text of the read-only usenet recovery. A pass proves only that
// the text states the rules. The probe's behaviour is in audit-media-probe.test.mjs.

const usenetRecovery = () => flat(rawBullet(stackFixes(), 'Usenet recovery.'))
const CURRENT = 'current server warning'

test('"current server warning" is defined once, and the row, the client-fault rule, Outage, and the bullets use it', () => {
  const defs = flat(skill).match(/A current server warning is [^.]*\./g) ?? []
  assert.equal(defs.length, 1, `"current server warning" has ${defs.length} definitions`)
  assert.equal(defs[0], 'A current server warning is a `mode=warnings` entry that names a server host and whose `time` is later than the host clock time of the `mode=warnings` read of the last audit.')
  assert.match(flat(stackHealth()), /With no recorded time, use the scope window\./)
  assert.ok(section('Step 3').includes('`text` and `time`'), 'Step 3 does not keep the `time` of each warning')
  const r = stackHealthRows()['Usenet servers']
  assert.ok(r.pass.includes(CURRENT) && r.fault.includes(CURRENT), 'the Usenet servers row does not use the term')
  assert.ok(clientFaultRule().includes(`(a \`servererror\` in the server status, or a ${CURRENT})`), 'the client-fault rule does not use the term')
  assert.match(clientFaultRule(), /report it, and do not remove or blocklist failed SABnzbd jobs while it holds/)
  const outage = flat(subsection(section('Step 4'), 'Classify a service failure')).match(/\*\*Outage:\*\*[^*]*/)[0]
  assert.ok(outage.includes(CURRENT), 'Outage does not use the term')
  assert.match(outage, /A connection fault of a usenet server \(a `servererror` or a current server warning\) goes to "Usenet recovery" in "Stack fixes" first\./)
  assert.match(outage, /For a usenet server, the 2-audit count goes on only while "Usenet recovery" does not fix the fault\./)
  assert.match(outage, /Report it, and restart nothing\./)
  assert.ok(stackFix('Service failures.').includes(CURRENT), 'the Service failures bullet does not use the term')
  assert.match(stackFix('Service failures.'), /goes to "Usenet recovery" first\. The 2-audit count goes on only while that does not fix the fault\./)
  assert.ok(usenetRecovery().includes(CURRENT), 'the Usenet recovery bullet does not use the term')
  // The old wording counted a warning of any age.
  assert.doesNotMatch(skill, /warning `text` (that )?names a server/)
})

test('the Gluetun control server: only `GET /v1/publicip/ip`, the key only in `X-API-Key`, and no other route or method', () => {
  const routes = [...skill.matchAll(/\/v1\/[\w/]*/g)].map((m) => m[0])
  assert.ok(routes.length >= 1, 'the skill reads no control-server route')
  assert.deepEqual([...new Set(routes)], ['/v1/publicip/ip'])
  assert.doesNotMatch(skill, /\/v1\/vpn/)
  assert.doesNotMatch(skill, /\bPUT\b/)
  assert.doesNotMatch(skill, /api_key=/i)
  assert.doesNotMatch(skill, /test_server/)
  const s3 = flat(section('Step 3'))
  assert.match(s3, /If memory records the control server, read `GET \/v1\/publicip\/ip` from inside a dependent \(`curl`, 10 s limit\)\./)
  assert.match(s3, /Call no other route of the control server\./)
  const s1 = flat(section('Step 1'))
  assert.match(s1, /how to reach the Gluetun control server from inside a dependent, and where the key of its read-only role is\. Read the key at run time\. Send it only in the `X-API-Key` header\. Pass the header to `curl -H @-` on stdin, or read the key inside the container\. Never put the key in the argv of a command, and never expand it inline in the transcript\. Never print it, and never put it in a URL\./)
  assert.equal(skill.match(/X-API-Key/g).length, 1, 'the key header is named in more than one place')
  // The key never goes into argv: no `-H 'X-API-Key: ...'` and no `$KEY` style expansion next to the header.
  assert.doesNotMatch(skill, /-H ['"]?X-API-Key/)
})

test('printed fields are allow-listed: the exit location, the server list, and the server status', () => {
  const s3 = flat(section('Step 3'))
  assert.match(s3, /Print only `country`, `region`, and `city`\. The answer also holds the IP, a host name that can contain it, and coordinates\./)
  assert.ok(s3.includes("piped into a filter that prints only each server's `name`, `host`, `port`, `ssl`, `enable`, `priority`, `connections`, and `quota`)"), 'the server-list filter is not the allow-list')
  assert.match(s3, /The server list holds the user name of each account, so never print, save, or log the unfiltered output\./)
  assert.ok(s3.includes("keep only each server's `servername`, `serveractive`, `servererror`, `serverwarning`, and `serveractiveconn`;"), 'the status filter is not the allow-list')
  assert.match(s3, /Also keep the `mbleft` of each downloading slot in the queue\./)
  assert.match(usenetRecovery(), /It prints only the host, the port, the class, and the median time in ms, and never the greeting text\./)
  assert.match(stackRows().Gluetun.use, /the exit location \(country, region, city\)\. The audit never starts, restarts, or recreates it: the watchdog of the VPN project owns its recovery\./)
  assert.match(stackRows().SABnzbd.use, /the greeting probe of its documented endpoints/)
  assert.match(flat(section('Known pitfalls')), /The public-IP answer of the Gluetun control server holds the IP, a host name, and coordinates\./)
})

test('Stack fixes order: "Tunnel or route fault" < "Usenet recovery" < "Port mismatch"', () => {
  const titles = bullets(stackFixes()).map((b) => (b.match(/^\*\*([^*]+)\*\*/) ?? [])[1])
  const at = ['Tunnel or route fault.', 'Usenet recovery.', 'Port mismatch.'].map((t) => titles.indexOf(t))
  assert.ok(at.every((i) => i >= 0), `titles: ${titles.join(' | ')}`)
  assert.deepEqual(at, [at[0], at[0] + 1, at[0] + 2], `order: ${titles.join(' | ')}`)
})

test('Usenet recovery: when it runs, cannot evaluate, the probe contract, the classes, and what a pass proves', () => {
  const u = usenetRecovery()
  assert.match(u, /^\*\*Usenet recovery\.\*\* Use this bullet when the Usenet servers row is a fault classed Outage, Local, or Unknown\. It holds only the probe and the decision\./)
  assert.match(u, /The result is cannot evaluate when the Gluetun-side check did not pass in this run, when SABnzbd is a dependent whose route is not Safe, or when "Tunnel or route fault" applies\./)
  assert.ok(u.includes('Run `docker exec -i <sabnzbd container> python3 -I - <endpoints> < <skill folder>/nntp_greeting_probe.py`. Copy nothing into the container or onto the host.'), 'the probe command is not the stdin form')
  assert.ok(existsSync(new URL('../../dot_claude/skills/audit-media/nntp_greeting_probe.py', import.meta.url)), 'the probe file is not in the skill folder')
  assert.match(u, /Run one probe command for each failing server \(one with a `servererror` or a current server warning\)\. Pass that server's live endpoint first, then the endpoints on its own list, without the live one if it is listed\./)
  assert.match(u, /The probe takes at most 10 endpoints\. With more, it cannot run\./)
  assert.match(u, /The probe opens TLS with a certificate and host-name check\. It reads only the greeting, sends `QUIT`, and never signs in\./)
  assert.match(u, /A probe that cannot run gives cannot evaluate\./)
  assert.match(u, /Give each endpoint as `<host>:<port>`, separated by spaces\. The probe takes at most 10 endpoints\. With more, it cannot run\. Run the command with a tool timeout of at least 30 s × the endpoint count \+ 60 s\. The probe prints the line of each endpoint as soon as that endpoint is done\. If the command times out, each endpoint with no line is unprobed\./)
  const classes = rawBullet(stackFixes(), 'Usenet recovery.').match(/^ {4}- (up|busy|down|flaky|unprobed): .+$/gm).map((l) => l.trim())
  assert.deepEqual(classes, [
    '- up: a 200 or 201 greeting in each of 3 tries.',
    '- busy: a 400 greeting, or a 502 greeting that names a connection limit, in each try.',
    '- down: each try fails with DNS, refused, no route, timeout, a certificate error, or a 502 greeting that does not name a connection limit.',
    '- flaky: any other mix.',
    '- unprobed: the command timed out before the probe printed a line for the endpoint.',
  ])
  assert.match(u, /At probe time, through the tunnel, the endpoint answered with a valid certificate for its name\. It does not prove a login, that articles are there, or speed\./)
  // The decision is an ordered list: the first case that applies wins.
  const raw = rawBullet(stackFixes(), 'Usenet recovery.')
  assert.match(u, /\*\*The decision\.\*\* Decide for each failing server on its own, with its own live endpoint and its own list\. Use the first case that applies, in this order:/)
  const cases = raw.split('**The decision.**')[1].split('**Asked once.**')[0].match(/^ {4}\d+\. .+$/gm).map((l) => l.trim())
  assert.deepEqual(cases, [
    '1. The list is not empty, and the live endpoint is not on it: this is a new class, asked once.',
    '2. The live endpoint is unprobed: the result is cannot evaluate.',
    '3. There is no endpoint list, or the list is empty: report the class of the live endpoint only. Never say "every listed endpoint is down", and never start the two-audit item of Step 7.',
    '4. The live endpoint is up, busy, or flaky: the classes of "Classify a service failure" apply.',
    '5. The live endpoint is down, and another listed endpoint is up: report "switch available".',
    '6. The live endpoint is down, and no listed endpoint is up, but at least one listed endpoint is not down: report "no switch available", with each class. The 2-audit count of Outage applies.',
    '7. Every endpoint on the list is down: report it with the exit location.',
  ])
  // Read-only: no write of any kind, and no SABnzbd server test.
  assert.doesNotMatch(u, /mode=|setPreferences|docker (start|restart|stop|rm)|compose|\bup -d\b|PUT|test_server/)
})

// Added by the tester as a proposed contract; now a pin. "The decision" has a
// case for an unprobed live endpoint, for a down live endpoint with no up
// alternative, and for no endpoint list, so that an empty list never reads as
// "every listed endpoint is down".
test('"The decision" covers an unprobed live endpoint, a down live endpoint with no up alternative, and the case with no endpoint list', () => {
  const decision = flat(rawBullet(stackFixes(), 'Usenet recovery.')).split('**The decision.**')[1].split('**Asked once.**')[0]
  assert.match(decision, /live endpoint is unprobed/)
  assert.match(decision, /no other listed endpoint is up|no listed endpoint is up/)
  assert.match(decision, /no (endpoint )?list/)
})

test('asked once: one "Needs your decision" item, a memory record of class, date, and ask, then one "Left as is" line', () => {
  assert.match(usenetRecovery(), /\*\*Asked once\.\*\* The item goes under "Needs your decision" one time\. Memory records its class, its date, and its ask\. Each later run gives it one "Left as is" line, as in "Port mismatch"\./)
  assert.match(flat(section('Step 1')), /The asked-once items: each class, with its date and its ask\./)
  assert.match(stackFix('Port mismatch.'), /Do not repeat it as a decision item in each run\./)
  const s7 = flat(section('Step 7'))
  assert.match(s7, /Give the exit location\. If memory records the server filter and the location is outside it, this is a new class, asked once\. With no filter, it is cannot evaluate, with no question\./)
  assert.match(flat(section('Step 1')), /The server filter: the VPN server filter, as region names only\./)
})

test('the endpoint list is optional, built under the domain rule, and never asked about', () => {
  const s1 = flat(section('Step 1'))
  assert.match(s1, /These facts are optional\. A missing one never leads to the Step 1 question:/)
  assert.match(s1, /Each entry is a host and a port that the provider documents for SSL or TLS\. Let P be the live host with its leftmost label removed\. P has at least two labels\. Each listed host is P or ends in `\.P`, and the docs page is served from P or a subdomain of P\./)
  assert.match(s1, /If memory holds no list, build it in the run under this rule, and record it\. If the rule cannot be met, build no list\. Never ask about the list\./)
  assert.match(s1, /When the list is built or changes, the report shows it in one line, with its source and date\./)
  // The optional facts sit under item 1, so the question of item 2 does not cover them.
  const item1 = section('Step 1').split(/^2\. /m)[0]
  for (const f of ['The endpoint list:', 'The control server:', 'The server filter:', 'The asked-once items:']) {
    assert.ok(item1.includes(`     - ${f}`), `${f} is not an optional fact of item 1`)
  }
})

test('the time of the warnings read comes from the host clock, and is recorded in the run folder', () => {
  // The warnings read, not the audit end: a warning that comes after the read
  // and before the end of the audit still counts in the next audit.
  assert.ok(flat(section('Step 3')).includes("(`mode=warnings`: each warning's `text` and `time`; right before this read, read the host clock with `date +%s` on the host)"),
    'Step 3 does not read the host clock right before the warnings read')
  assert.match(flat(section('Step 7')), /Record the host clock time of the Step 3 `mode=warnings` read \(`date \+%s` on the host\) in the run folder, never the Mac clock\./)
  assert.match(flat(stackHealth()), /later than the host clock time of the `mode=warnings` read of the last audit/)
  assert.doesNotMatch(skill, /audit end/)
})

test('the Step 7 record holds the class of each probed endpoint and whether every listed endpoint was down', () => {
  assert.match(flat(section('Step 7')), /Also record in memory and in the vault runbook: the class of each probed endpoint, and whether the list was not empty and every listed endpoint was down\./)
})

// The two-audit sentence sits in the Stack health list of Step 7, and it sends
// one item to "Needs your decision".
test('two audits with every listed endpoint down: the Stack health list sends one item to "Needs your decision" that cannot tell an outage from a blocked exit', () => {
  const s7 = flat(section('Step 7'))
  const health = s7.split('**Stack health:**')[1].split('**Fixed:**')[0]
  assert.ok(health.includes('When the list was not empty and every listed endpoint was down, in this audit and in the last one, give one item under "Needs your decision".'),
    'the two-audit sentence is not in the Stack health list')
  assert.match(s7, /When the list was not empty and every listed endpoint was down, in this audit and in the last one, give one item under "Needs your decision"\. The audit never probes outside the tunnel, so the evidence cannot tell a provider outage from a blocked VPN exit\. Recommend a region change, which stays a hard limit\./)
  inOrder(s7, ['**Stack health:**', 'When the list was not empty and every listed endpoint was down', '**Fixed:**'], 'Step 7')
  assert.match(hardLimit('VPN provider, region, and kill switch.'), /A change of VPN region/)
  assert.match(flat(section('Known pitfalls')), /A connect timeout shows in `mode=warnings` or `serverwarning`, not in `servererror`\. SABnzbd keeps old warnings until a restart\./)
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
})

// Updated in gate round 3 (Design A): the two Gluetun items (the ladder and probe recreate, and the
// ExitCode start) are gone, and the two procedure items are one.
test('restart and start exceptions are one closed list of two, all in "Stack fixes", with no Gluetun item', () => {
  const raw = rawBullet(hardLimits(), 'Restart any container.')
  const b = flat(raw)
  assert.match(b, /Also start no stopped container/)
  assert.match(b, /Never start, restart, or recreate Gluetun: the watchdog of the VPN project owns its recovery\. The exceptions are all in "Stack fixes", and this is the full list/)
  const items = raw.match(/^\s+- .+$/gm) ?? []
  assert.equal(items.length, 2, `the restart and start list has ${items.length} items, not 2`)
  for (const re of [/The "Start a Gluetun dependent safely" procedure: the start of a dependent that has an open marker \(`qbittorrent-stopped-by-audit` or `sabnzbd-stopped-by-audit`\), and the stopped recreate before that start\. It never starts, restarts, or recreates Gluetun/,
    /One starvation restart of each app in a run, through the app's own API/]) assert.match(b, re)
  assert.doesNotMatch(b, /ExitCode|VPN ladder|probe/)
  assert.match(stackFix('Report only.'), /Start no stopped container other than the starts that "Restart any container" lists/)
})

// Retargeted in gate round 3 (Design A): the audit starts no Gluetun at all. A crashed Gluetun is the
// watchdog's; a Gluetun stopped on purpose (0, 137, 143) goes to the user, as ladder step 2 sent it.
test('a Gluetun stopped on purpose goes to the user, and the audit never starts Gluetun', () => {
  const t = flat(rawBullet(stackFixes(), 'Tunnel or route fault.'))
  assert.match(t, /2\. If Gluetun is stopped on purpose, the watchdog leaves it stopped\. Put it under "Needs your decision", and skip steps 3 and 4\./)
  assert.match(flat(stackFixes()), /\*\*Stopped on purpose\.\*\* A container is stopped on purpose when its status is `exited`, its `ExitCode` is 0, 137, or 143, and its `State\.Error` is empty\./)
  assert.ok(section('Step 3').includes('`ExitCode`'), 'Step 3 does not read `ExitCode`')
})

// Retargeted in gate round 3 (Design A): the VPN ladder is gone. The bullet that replaces it stops
// nothing, leaves the pause file absent, reads the watchdog, rechecks a bounded number of times, starts
// a marked dependent only through the procedure after a Gluetun-side pass, and reports what is left.
test('tunnel or route fault: no stop, no pause file, the watchdog read, a bounded recheck, a gated start, and the report', () => {
  const raw = rawBullet(stackFixes(), 'Tunnel or route fault.')
  inOrder(raw, ['Stop no dependent for it', 'If Gluetun is stopped on purpose', 'Make sure that no pause file of this run exists', 'Read the watchdog log and its state files again',
    'Recheck at most 3 times, 5 minutes apart', 'After the Gluetun-side check passes, run "Start a Gluetun dependent safely"', 'If a check is still a fault after the last recheck, put it first in the report'], 'tunnel or route fault')
  const b = flat(raw)
  assert.match(b, /The watchdog of the VPN project owns the recovery of Gluetun, and of a dependent that is offline or stranded\./)
  assert.match(b, /Stop no dependent for it: only the standing stop rule stops a dependent, on a Leak\./)
  assert.match(b, /Make sure that no pause file of this run exists, so that the watchdog can act\./)
  assert.match(b, /Read the watchdog log and its state files again, as Step 3 does: what it did, its attempt count, and when its next attempt is due\./)
  assert.match(b, /4\. Recheck at most 3 times, 5 minutes apart: the Gluetun-side check, and the dependent-side check of each running dependent\./)
  assert.match(b, /If a check is still a fault after the last recheck, put it first in the report, with what the watchdog log and state files show\. Each open marker stays open\. The next audit checks again\./)
  // It names no Gluetun write of its own.
  assert.doesNotMatch(b, /`docker (start|restart|exec|run)|\bup -d\b|refresh the server list/)
  const checks = flat(stackFixes())
  assert.match(checks, /\*\*The Gluetun-side check:\*\* `tunnel_up` is true, and fresh reads inside Gluetun meet Safe in each IP family that counts\. The `NetworkMode` part of Safe and of Unproven does not apply\. If Gluetun is stopped, or `tunnel_up` is false, the check is a fault, even when a read is unknown\. It can run while qBittorrent is stopped/)
  assert.match(checks, /\*\*The qBittorrent-side check:\*\* a fresh `NetworkMode` read and fresh reads inside qBittorrent, in each IP family that counts, show that the route of qBittorrent is Safe/)
})

// Retargeted in gate round 3 (Design A): the Leak bullet calls the procedure after a Gluetun-side pass,
// and hands a failed Gluetun-side check to "Tunnel or route fault".
test('the leak case leads to the procedure or to "Tunnel or route fault"; the Leak and marker bullets start qBittorrent only through the procedure, after the Gluetun-side check', () => {
  assert.match(flat(stackFix('Tunnel or route fault.')), /Use this bullet when the Gluetun-side check is a fault, or when the dependent-side check of a running dependent is a fault that is not a Leak/)
  assert.match(stackFix('Leak.'), /Then do the Gluetun-side check\. If it passes, run "Start a Gluetun dependent safely" for the dependent\. If it fails, use "Tunnel or route fault", which runs the procedure after a later pass/)
  const marker = stackFix('qBittorrent stopped by an earlier audit.')
  assert.match(marker, /do the Gluetun-side check\. If it passes, run "Start a Gluetun dependent safely"/)
  for (const t of ['Leak.', 'qBittorrent stopped by an earlier audit.']) {
    const b = stackFix(t)
    assert.doesNotMatch(b, /the tunnel check/, `${t} still needs the tunnel check, which reads the stopped qBittorrent`)
    // A caller states none of the procedure's steps.
    assert.doesNotMatch(b, /docker (start|restart)|up -d|read `current_network_interface`/, `${t} repeats a step of the procedure`)
  }
})

// Updated: the procedure's stopped recreate of one dependent names Gluetun, with no --no-deps:
// on Compose 2.20.1 the --no-deps form left NetworkMode as `service:<gluetun>`, and the
// dependent could not start. It never leaves the dependent running.
// Updated in gate round 3 (Design A): the ladder and probe recreates of Gluetun are gone, and so is
// the compose edit, so this pins one recreate, no Gluetun `up -d`, and no edit record.
test('every recreate uses --pull never; the only recreate is the stopped one of a dependent; the skill pulls no image and edits no compose file', () => {
  const ups = [...skill.matchAll(/up (?:-d|--no-start)([^`\n]*)/g)].map((m) => m[1])
  // One recreate exists: one dependent, stopped, inside the procedure. (`up -d` in prose names no service.)
  const calls = ups.filter((u) => u.includes('<'))
  assert.equal(calls.length, 1, `${calls.length} recreate commands found, not 1`)
  for (const u of calls) assert.match(u, /--pull never </, `a recreate does not use --pull never:${u}`)
  // No recreate of a single dependent can leave it running: the only form is `up --no-start`.
  const dep = [...skill.matchAll(/up (-d|--no-start)[^`\n]*<(?:qbittorrent|sabnzbd|dependent) service>/g)].map((m) => m[1])
  assert.deepEqual(dep, ['--no-start'])
  assert.match(skill, /If compose cannot recreate it stopped, do not recreate it: keep the dependent stopped, keep the marker open/)
  // The stopped recreate names Gluetun, recreates only the one dependent, and never uses --no-deps.
  const stoppedUps = [...skill.matchAll(/up --no-start([^`\n]*)/g)].map((m) => m[1])
  assert.deepEqual(stoppedUps, [' --pull never <gluetun service> <dependent service>'])
  const gluetun = [...skill.matchAll(/up -d([^`\n]*)/g)].map((m) => m[1]).filter((u) => u.includes('<gluetun service>'))
  assert.equal(gluetun.length, 0, `${gluetun.length} Gluetun \`up -d\` calls found, not 0`)
  assert.doesNotMatch(skill, /docker pull|--pull (always|missing)/)
  const out = hardLimit('Outside the stack, and host-level changes.')
  assert.match(out, /Image updates belong to update-homelab: this skill pulls no image and changes no image tag\. It edits no compose file and no `\.env` file: each such change is a decision for the user\. Its only compose calls are the route read, the dry run, and the stopped recreate in "Start a Gluetun dependent safely", and it runs no compose `up -d`\./)
  assert.match(out, /Each container recreate in this skill uses `--pull never`\. Every compose call that creates, recreates, or starts a dependent also names the Gluetun service, and never uses `--no-deps`/)
  assert.doesNotMatch(skill, /compose or `\.env` edit/)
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
  // Updated in gate round 4: item 12 names each dependent, not only qBittorrent.
  assert.match(s6, /After the early write, do the checks of the rows that read a stopped dependent \(qBittorrent or SABnzbd\) again when that dependent runs again\. Cannot evaluate stays only if the dependent does not come back\./)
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
  // Updated in gate round 3 (Design A): the VPN ladder and the probe are gone from Stack fixes.
  const allowed = ['Start a Gluetun dependent safely.', 'qBittorrent stopped by an earlier audit.', 'Starvation.']
  let seen = 0
  for (const b of bullets(stackFixes())) {
    const hits = b.match(RESTART_CMD) ?? []
    if (!hits.length) continue
    seen += hits.length
    assert.ok(allowed.some((t) => b.startsWith(`**${t}`)), `a Stack fixes bullet restarts or starts outside the closed list: ${b.slice(0, 80)} (${hits.join(', ')})`)
  }
  assert.ok(seen >= 3, `only ${seen} restart or start commands found in Stack fixes; the scan is not seeing them`)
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
// Retargeted in gate round 3 (Design A): the repair path is now the procedure, or
// "Tunnel or route fault" when the Gluetun-side check fails.
test('a VPN leak (the early write) leads into a repair path, not only a VPN tunnel fault', () => {
  const leak = flat(stackFix('Leak.'))
  const linked = /run "Start a Gluetun dependent safely"/.test(leak) && /use "Tunnel or route fault"/.test(leak)
  assert.ok(linked, `the Leak bullet reaches neither the procedure nor "Tunnel or route fault": "${leak}"`)
})

// DEFECT PROOF. Ladder step 2 says: for ExitCode 0, 137, or 143, do not start
// Gluetun. But the ladder goes on while the check still fails, and step 4 is
// `docker restart`, which starts a stopped container. So a user-stopped
// Gluetun is started anyway, against "Also start no stopped container".
// Retargeted in gate round 3 (Design A): the ladder is gone; step 2 of "Tunnel or route fault" must
// still end the wait for a Gluetun that was stopped on purpose, since the watchdog leaves it stopped.
test('tunnel or route fault: a Gluetun stopped on purpose (0, 137, 143) skips the watchdog wait', () => {
  const raw = rawBullet(stackFixes(), 'Tunnel or route fault.')
  const step2 = flat(raw.slice(raw.search(/^\s+2\. /m), raw.search(/^\s+3\. /m)))
  assert.match(step2, /stopped on purpose, the watchdog leaves it stopped/)
  assert.match(step2, /skip steps 3 and 4/, `step 2 does not skip the recheck for a Gluetun that nothing will start: "${step2}"`)
})

// DEFECT PROOF. Ladder step 6 and probe step 6 start qBittorrent (reattach)
// before the leak check from its side (step 7 / step 6). If that check fails,
// the text says "leave qBittorrent stopped", but qBittorrent is running at
// that point. The failure branch must stop it again.
// Retargeted in gate round 3 (Design A): the ladder and probe failure branches are gone; the procedure's
// own "stopped again" outcome is the one stop after a start.
test('the procedure: a failed check after its own start stops the dependent again', () => {
  // Updated in gate round 5: step c also writes the note "stopped again by the procedure" and the failed check's result.
  assert.match(flat(stackFix('Start a Gluetun dependent safely.')), /If it does not pass \(a fault or cannot evaluate\), stop the dependent \(`docker stop`\) to undo this start, keep the marker open, and write the time of this stop into it as its stop time\. Next to the stop time, write the note "stopped again by the procedure" and the result of the failed dependent-side check: the Leak trigger \(the `NetworkMode`, an equal IP family, or the kill-switch probe\), or "cannot evaluate"\. Report the result\. The outcome is "stopped again"/)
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
  // Updated in gate round 3 (Design A): the ladder's ExitCode read is gone; step e reads the end state by field.
  assert.match(flat(procedure()), /read the `\.State\.Status`, `\.State\.ExitCode`, and `\.State\.Error` of the dependent, each with `docker inspect --format`/)
})

test('an interface-only fault does not run "Tunnel or route fault" and does not stop qBittorrent; it is a qBittorrent setting for the user', () => {
  const b = stackFix('Interface only.')
  assert.match(b, /Gluetun-side check and the qBittorrent-side check pass/)
  assert.match(b, /only false condition of the VPN tunnel row is `current_network_interface`/)
  // Updated in gate round 3 (Design A): the ladder (and its "except Interface only" trigger) is gone.
  assert.match(b, /do not use "Tunnel or route fault", and do not stop qBittorrent/)
  assert.match(b, /"Needs your decision" as a qBittorrent setting/)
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
test('a misrouted qBittorrent (NetworkMode not the current Gluetun) is never started or restarted by "Tunnel or route fault" or the Leak fix', () => {
  // Retargeted after the rework: the dead-target sentence is gone, and the start
  // logic moved into "Start a Gluetun dependent safely", which the ladder and the Leak fix call.
  const deadTarget = /If `NetworkMode` points at a container that no longer exists, or at a stopped container that is not Gluetun, do step 1, then steps 5 to 7\./
  // Updated in gate round 3 (Design A): "Tunnel or route fault" replaces the ladder as the caller.
  const ladder = flat(rawBullet(stackFixes(), 'Tunnel or route fault.'))
  const leak = stackFix('Leak.')
  const calls = /Start a Gluetun dependent safely/.test(ladder) && /Start a Gluetun dependent safely/.test(leak)
  const text = ladder.replace(deadTarget, '') + ' ' + leak + ' ' + (calls ? stackFix('Start a Gluetun dependent safely.') : '')
  assert.match(text, /NetworkMode|network[_ ]mode|current Gluetun ID|namespace of (the current )?Gluetun/i,
    'neither the ladder nor the Leak fix checks where qBittorrent is attached before it starts it; ' +
    'on the NetworkMode trigger, step 6 `docker restart`s qBittorrent onto the home network')
})

// --- Round 3: one start procedure ---------------------------------------------
//
// Every start path calls "Start a Gluetun dependent safely", and only that bullet starts,
// restarts, or recreates qBittorrent. A pass proves only that the text says so.

const procedure = () => stackFix('Start a Gluetun dependent safely.')

test('only "Start a Gluetun dependent safely" starts, restarts, or recreates qBittorrent; it comes before the Leak bullet', () => {
  const titles = bullets(stackFixes()).map((b) => (b.match(/^\*\*([^*]+)\*\*/) ?? [])[1])
  assert.ok(titles.indexOf('Start a Gluetun dependent safely.') >= 0 && titles.indexOf('Start a Gluetun dependent safely.') < titles.indexOf('Leak.'), `order: ${titles.join(' | ')}`)
  // Updated in gate round 4 (tester): the ladder is gone; a crashed dependent is the watchdog's, and a dependent stopped on purpose returns only through the procedure.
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
  // Updated in gate round 4: the route read comes first, before any write of step b, then the dry run.
  assert.match(p, /First read the route that compose gives the dependent/)
  assert.match(p, /If the route read passes, read the `NetworkMode` of the dependent and the current Gluetun ID/)
  assert.match(p, /If not, first run the same recreate as a dry run/)
  assert.match(p, /If the dry run names no Recreate, Create, or Start for the Gluetun container, recreate the dependent stopped, in one `up` that names Gluetun/)
  assert.match(p, /Then read `NetworkMode` again\. If it is now `container:<current Gluetun ID>`, start the dependent/)
  // Updated in gate round 3 (Design A): after the stopped recreate the dependent is `created`, not stopped,
  // so the branch says "do not start it" and step e reads the state it ends in.
  assert.match(p, /If it is still not, do not start it, keep the marker open, put it under "Needs your decision" as a compose routing fault/)
  assert.doesNotMatch(p, /This is the only result that stops qBittorrent again|docker restart/)
  assert.match(p, /It starts only a stopped dependent, and it never starts, restarts, or recreates Gluetun\. It has exactly three outcomes, and every caller handles all three: "started", "stopped again", and "not started"/)
  assert.match(p, /If it is wrong, do not stop qBittorrent\. Put it under "Needs your decision" as a qBittorrent setting/)
})

// Renamed in gate round 4 (tester): the old name said the gone or stopped target "takes the normal ladder";
// Design A removed the ladder, and the body only pins that Step 1 does not stop such a dependent.
test('the dead-target short path is gone; a dependent on a gone or stopped target is not a Leak and is not stopped', () => {
  assert.doesNotMatch(skill, /then steps 5 to 7/)
  assert.match(flat(section('Step 1')), /That is not a Leak, and the result is cannot evaluate\. Do not stop the dependent/)
})

// Updated in gate round 3 (Design A): the ladder step 1 marker rules are gone (the audit writes a
// marker only on a Leak stop), so the no-marker rule is the procedure's step a.
test('marker lifecycle: the audit never starts a qBittorrent the user stopped; a running qBittorrent with an open marker is checked and closed', () => {
  assert.match(procedure(), /With no open marker, the dependent was stopped outside the audit: never start it/)
  assert.match(flat(stackFix('Tunnel or route fault.')), /Stop no dependent for it: only the standing stop rule stops a dependent, on a Leak/)
  const m = stackFix('qBittorrent stopped by an earlier audit.')
  assert.match(m, /If qBittorrent runs, a person or a different tool started it\. First write the start time into the marker, with the note "started outside the audit"/)
  assert.match(m, /The audit will not start this qBittorrent after a later stop by the user/)
  assert.match(m, /Then do the qBittorrent-side check\. If it passes, nothing more is needed\. On a Leak, the standing stop rule stops qBittorrent and writes a new marker\. On any other fault, leave qBittorrent running, and use "Tunnel or route fault"/)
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

test('start-path trace: the only callers of the procedure are the Leak bullet, "Tunnel or route fault", and the marker bullet, each after a Gluetun-side pass', () => {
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
  // Updated in gate round 3 (Design A): the callers are the Leak bullet, "Tunnel or route fault", and the marker bullet.
  assert.deepEqual([...new Set(callers)].sort(), ['Leak.', 'Tunnel or route fault.', 'qBittorrent stopped by an earlier audit.'])
  assert.doesNotMatch(skill, /from ladder step 6|VPN ladder/)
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
// Renamed in gate round 4 (tester): the ladder is gone; the body checks agreement with the procedure's step a.
test('Step 1\'s offline reattach promise agrees with the procedure, which never starts a dependent that was stopped with no marker', () => {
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
  // Updated in gate round 3 (Design A): the ladder is gone; the procedure's step a is the no-marker rule.
  assert.match(procedure(), /With no open marker, the dependent was stopped outside the audit: never start it/)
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
test('a dependent stop is only in the standing stop rule (with the early write) and the procedure undo of its own start', () => {
  // Imperative stops; "do not stop" and "keep qBittorrent stopped" are not stops.
  const stopRe = /(?<!not )\bstop (the |that )?(qBittorrent|SABnzbd|dependent|container)( container)?\b/i
  const allowed = [
    /^\*\*The standing stop rule\.\*\*/, // the one rule
    /^\*\*The one early write\.\*\*/, // the rule applied before Step 5
    /^- \*\*c\.\*\* Do the dependent-side check\. If it does not pass \(a fault or cannot evaluate\), stop the dependent \(`docker stop`\) to undo this start/, // the procedure's "stopped again"
  ]
  let seen = 0
  for (const para of skill.split(/\n(?=\s*(?:- |\d+\. |\*\*)|\n)/)) {
    const t = para.trim()
    if (!stopRe.test(t)) continue
    seen++
    assert.ok(allowed.some((re) => re.test(t)), `a dependent stop outside the allowed places: ${t.slice(0, 140)}`)
  }
  // Updated in gate round 3 (Design A): ladder steps 1 and 5 are gone, so one other stop is left.
  assert.ok(seen >= 3, `only ${seen} dependent stops found; the scan is not seeing them`)
  assert.match(flat(stackFixes()), /This rule is the only text that stops a dependent for a Leak/)
  assert.match(flat(stackFixes()), /One other stop exists, and it is not a leak response: step c of "Start a Gluetun dependent safely", which undoes its own start\./)
  assert.match(stackFix('qBittorrent stopped by an earlier audit.'), /On a Leak, the standing stop rule stops qBittorrent and writes a new marker\. On any other fault, leave qBittorrent running/)
  assert.match(flat(section('Step 6')), /If a recheck finds a Leak while a dependent runs, the standing stop rule applies/)
})

test('every caller of "Start a Gluetun dependent safely" handles all three outcomes', () => {
  const outcomes = ['"started"', '"stopped again"', '"not started"']
  const p = procedure()
  for (const o of outcomes) assert.ok(p.includes(`The outcome is ${o}`), `the procedure never ends with ${o}`)
  // Updated in gate round 3 (Design A): the callers are "Tunnel or route fault", the Leak bullet, and the marker
  // bullet. After "not started" a caller no longer claims the dependent "stays stopped": step e can leave it `created`.
  const tunnel = flat(stackFix('Tunnel or route fault.'))
  assert.match(tunnel, /report each outcome \("started", "stopped again", or "not started"\)/)
  assert.match(stackFix('Leak.'), /Report the outcome \("started", "stopped again", or "not started"\)/)
  const marker = stackFix('qBittorrent stopped by an earlier audit.')
  assert.match(marker, /After "started", nothing more is needed\. After "stopped again" or "not started", the marker stays open, and the audit does not start qBittorrent again in this run: report the outcome/)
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
  // Updated in gate round 3 (Design A): the ladder steps and the probe that cannot evaluate never started are gone.
  for (const t of ['A check fails only on a fault', 'It never starts a dependent', 'It stops a dependent only in step c of "Start a Gluetun dependent safely". Both']) {
    assert.ok(sf.includes(t), `Stack fixes lacks "${t}"`)
  }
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
  // Updated in gate round 5: the stop time is still written; the note follows it.
  assert.match(procedure(), /keep the marker open, and write the time of this stop into it as its stop time\./)
})

test('the running branch says which rule stops qBittorrent when its check fails', () => {
  // Updated in gate round 3 (Design A): only a Leak stops it; any other fault leaves it running for the watchdog.
  assert.match(stackFix('qBittorrent stopped by an earlier audit.'), /On a Leak, the standing stop rule stops qBittorrent and writes a new marker\. On any other fault, leave qBittorrent running, and use "Tunnel or route fault"\./)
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

// Retargeted in gate round 3 (Design A): the 2-minute tunnel wait after an audit recreate is gone; the wait
// for the watchdog is bounded instead (a count and a spacing).
test('the wait for the watchdog is bounded: at most 3 rechecks, 5 minutes apart', () => {
  assert.match(flat(stackFix('Tunnel or route fault.')), /Recheck at most 3 times, 5 minutes apart: the Gluetun-side check, and the dependent-side check of each running dependent\./)
  assert.doesNotMatch(skill, /Wait for the tunnel/)
})

// Updated: narrowed to "stopped on purpose". Gate round 4 (tester): a crashed dependent is now the watchdog's, not the ladder's.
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

// Retargeted in gate round 3 (Design A): "Tunnel or route fault" (report and recheck; no stop) replaces the ladder.
test('the new catch-all route passes the VPN leak row and fails the VPN tunnel row, so "Tunnel or route fault" (not the early write) handles it', () => {
  // A qBittorrent left with only loopback is "not a Leak": the early write stops
  // only on a Leak, so the audit does not stop it, and the watchdog repairs it.
  // That needs the leak row to let it through and the tunnel row to fault on it.
  assert.match(step1Flat(), /It is not a Leak, and each check in "Stack fixes" is a fault on it\./)
  assert.match(flat(earlyWrite()), /If the route of a dependent is a Leak while it runs/)
  const rows = section('Step 4').split('\n')
  const leak = rows.find((l) => l.startsWith('| VPN leak |'))
  const tunnel = rows.find((l) => l.startsWith('| VPN tunnel |'))
  assert.ok(leak && tunnel, 'the VPN leak or VPN tunnel row moved')
  assert.match(leak.split('|')[2], /The route is not a Leak, and no IP family that counts is unknown/)
  assert.match(tunnel.split('|')[3], /A check is a fault/)
  assert.match(flat(stackFix('Tunnel or route fault.')), /or when the dependent-side check of a running dependent is a fault that is not a Leak/)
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
  // Updated in gate round 3 (Design A): the audit reads the watchdog state to explain what recovery is doing.
  assert.match(s1, /The watchdog of the VPN project, if one exists: its pause file, its log, and its state files/)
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
  // Updated in gate round 3 (Design A): "Tunnel or route fault" replaces the ladder and probe reattach.
  assert.match(flat(stackFix('Tunnel or route fault.')), /run "Start a Gluetun dependent safely" once for each dependent that has an open marker/)
})

test('the watchdog pause file wraps only the procedure\'s reads and writes, a forgotten one stops all repair, and its log is a read-only input', () => {
  const sf = flat(stackFixes())
  // Updated in gate round 2: the pause covers only the writes to Gluetun or a dependent and their checks.
  // Updated in gate round 3 (Design A): the audit writes nothing to Gluetun, so the pause wraps only each
  // call of the procedure, and is never held while the watchdog must repair Gluetun.
  // Updated in gate round 4: the pause covers step b's reads too, and the 6-hour expiry is not current behaviour.
  const first = 'Do these before all other fixes. If memory records a watchdog with a pause file for the VPN project, create the pause file right before the reads of step b of each call of "Start a Gluetun dependent safely" (the route read, the `NetworkMode` and Gluetun ID reads, and the dry run), so that the reads that gate a write and the write run under one pause. Before you create it, look for a pause file. If a pause file already exists that this run did not create, make no write: do not create the pause file, and do not delete it. Put it first in the report, with its age, and end the procedure. The outcome is "not started". Delete the pause file that this run created when that call ends, on every exit path. Report a pause file you could not create or delete.'
  assert.match(sf, /Create it at no other time: while it exists, the watchdog repairs neither Gluetun nor a dependent\./)
  assert.ok(sf.trim().startsWith(first), `the pause-file step does not follow "Do these before all other fixes.": ${sf.slice(0, 160)}`)
  assert.match(sf, /The watchdog does not clear a pause file, and a forgotten one stops all repair\. Memory records whether the watchdog alerts on a stale one\./)
  assert.doesNotMatch(skill, /6 hours/)
  assert.ok(sf.indexOf('pause file') < sf.indexOf('**The standing stop rule.**'), 'the pause-file step comes after a stack-fix rule')
  // The pause file is the one file delete outside the tagged list; it is named, like the webhook undo.
  assert.match(flat(subsection(act(), 'The deletes this skill can do')), /The watchdog pause file in "Stack fixes" is not on it either: the run deletes only the pause file that it created, and that file is no user data\./)
  assert.match(flat(section('Step 3')), /If memory records a watchdog for the VPN project, read the last 50 lines of its log as a read-only health input/)
  // Updated in gate round 5: the watchdog log shows runs, not pause files. The stale pause-file
  // alert sentence that follows is pinned by its own test (PR #113), not here.
  assert.match(flat(section('Step 7')), /If Step 3 read a watchdog log, give each restart, recreate, or paused run that it shows since the last audit, and the age of any pause file that exists now\./)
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
// Retargeted in gate round 3 (Design A): the path is now the watchdog, with "Tunnel or route fault"
// reporting and rechecking it; its trigger must still name each dependent, not only qBittorrent.
test('a running SABnzbd attached to a gone or restarted Gluetun has a path (report and recheck), as qBittorrent has through the VPN tunnel row', () => {
  assert.match(flat(stackFix('Tunnel or route fault.')), /Use this bullet when[^.]*(dependent|SABnzbd)/)
})

// Regression pins: the skill says "The watchdog uses the same rule", and
// update-homelab updates the same namespace group. If one skill changes the
// stopped-on-purpose test or the pause-file rule and the other does not, one
// tool starts a dependent that the other kept stopped, or leaves a pause file
// that stops all repair.
const homelab = readFileSync(new URL('../../dot_claude/skills/update-homelab/SKILL.md', import.meta.url), 'utf8')

// Updated in gate round 3 (Design A): the definition moved from ladder step 4 to its own paragraph in
// "Stack fixes", and the Gluetun crash test of ladder step 2 is now the "stopped on purpose" test of
// "Tunnel or route fault" step 2.
test('both skills define "stopped on purpose" with the same exit codes and the same State.Error condition', () => {
  const am = (flat(stackFixes()).match(/\*\*Stopped on purpose\.\*\*[^*]*/) ?? [''])[0]
  const uh = flat(homelab)
  assert.match(am, /its status is `exited`, its `ExitCode` is 0, 137, or 143, and its `State\.Error` is empty/)
  assert.match(uh, /its status is `exited`, its exit code is 0, 137, or 143, and its `State\.Error` is empty/)
  const codes = (s) => (s.match(/(?:ExitCode` is|exit code is) ([\d, or]+)/) ?? ['', ''])[1].match(/\d+/g)
  assert.deepEqual(codes(am), codes(uh))
  assert.match(am, /The watchdog uses the same rule/)
  assert.match(flat(stackFix('Tunnel or route fault.')), /If Gluetun is stopped on purpose, the watchdog leaves it stopped/)
})

// Updated in gate round 4: the watchdog never clears a pause file, so neither
// skill states an expiry. Since 2026-12-02 it also logs an alert for a pause
// file older than its limit; memory records whether the watchdog alerts, and Step 3 and Step 7 report each alert it logged.
test('both skills give the same watchdog pause-file rule: delete on every exit path, and the watchdog does not clear a forgotten one', () => {
  const am = flat(stackFixes())
  const uh = flat(homelab)
  for (const t of ['on every exit path. Report a pause file you could not create or delete.', 'The watchdog does not clear a pause file, and a forgotten one stops all repair. Memory records whether the watchdog alerts on a stale one.']) {
    assert.ok(am.includes(t), `audit-media lacks "${t}"`)
    assert.ok(uh.includes(t), `update-homelab lacks "${t}"`)
  }
})

// Updated in gate round 3 (Design A): no Gluetun `up` is left at all; only the procedure's dry run and
// stopped recreate name the Gluetun service.
test('no Gluetun `up` is left: only the procedure\'s dry run and stopped recreate name Gluetun, and no `docker restart` is left', () => {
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
  assert.equal(ups, 0, `${ups} Gluetun ups found, not 0`)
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
  // Updated in gate round 3 (Design A): the ladder and probe ups are gone from audit-media.
  assert.ok(seen >= 4, `only ${seen} compose calls on a dependent found; the scan is not seeing them`)
})

// Updated in gate round 2: the config-hash compare is replaced by a dry run of the same `up`.
test('procedure step b: a dry run of the same up first, then one stopped recreate that names Gluetun, with no --no-deps', () => {
  const p = flat(procedure())
  // Updated in gate round 4: the route read precedes the dry run.
  inOrder(p, ['First read the route that compose gives the dependent', 'If the route read passes, read the `NetworkMode`', 'If not, first run the same recreate as a dry run', '`docker compose -p <project> -f <files> up --dry-run --no-start --pull never <gluetun service> <dependent service>`',
    'If the dry run names no Recreate, Create, or Start for the Gluetun container, recreate the dependent stopped',
    '`docker compose -p <project> -f <files> up --no-start --pull never <gluetun service> <dependent service>`'], 'procedure step b')
  assert.match(p, /If the dry run fails, its output cannot be read, or it names a Recreate, Create, or Start for the Gluetun container, do not recreate: the real `up` would recreate Gluetun and leave it created but not running, which strands each running dependent\. A changed Gluetun config and a moved Gluetun image tag both show here\. Keep the dependent stopped, keep the marker open, put it under "Needs your decision" as a compose routing fault, and end the procedure\. The outcome is "not started"/)
  assert.doesNotMatch(p, /Gluetun stays as it is/)
  assert.match(p, /Because the dry run named no change to Gluetun, this `up` leaves Gluetun as it is\. Never add `--no-deps` here: on Compose 2\.20\.1 it leaves `NetworkMode` as `service:<gluetun service>`, and the dependent cannot start/)
  assert.match(hardLimit('Outside the stack, and host-level changes.'), /Every compose call that creates, recreates, or starts a dependent also names the Gluetun service, and never uses `--no-deps`/)
})

// Retargeted in gate round 3 (Design A): an offline or stranded running dependent is the watchdog's to fix;
// the audit reports it, rechecks, and stops nothing for it.
test('a running dependent on a gone or other container, or stranded, is reported and rechecked, not fixed by the audit', () => {
  const l = flat(stackFix('Tunnel or route fault.'))
  assert.match(l, /The watchdog of the VPN project owns the recovery of Gluetun, and of a dependent that is offline or stranded\./)
  assert.match(l, /a fault that is not a Leak, for example when it is offline or stranded, as Step 1 defines them/)
  assert.match(flat(section('Known pitfalls')), /A dependent \(qBittorrent or SABnzbd\) that is attached to a Gluetun container that no longer exists is offline\. That is not a leak\. The watchdog reattaches a running one, and the audit reports it\./)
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

// Retargeted in gate round 3 (Design A): ladder step 5 is gone, so step c of the procedure is the one
// undo of a start that ends Unproven or a fault.
test('only step c of the procedure undoes a start that ends Unproven, and cannot evaluate stops nothing else', () => {
  assert.match(flat(stackFixes()), /It stops a dependent only in step c of "Start a Gluetun dependent safely"\./)
  assert.match(defOf('Unproven:'), /step c of "Start a Gluetun dependent safely" undoes a start that ends Unproven\. Otherwise it stops no running dependent/)
})

// Updated in gate round 2: step 4's text now matches the qBittorrent marker rule (only a crashed SABnzbd goes in).
// Retargeted in gate round 3 (Design A): the audit's Gluetun `up` is gone; a crashed dependent (not stopped on
// purpose) is the watchdog's to bring up, and only a marked dependent returns through the procedure.
test('a crashed dependent is the watchdog\'s; only a dependent with an open marker returns through the procedure, everywhere', () => {
  assert.doesNotMatch(skill, /stopped with no open marker|If it is stopped and no open marker exists|A dependent that crashed/)
  assert.match(flat(stackFixes()), /it brings up a Gluetun or a dependent that is stopped in any other way, for example one that is `created`, or one with `State\.Error` set\./)
  assert.match(procedure(), /Run it only when the Gluetun-side check passed in this run, and an open marker of the dependent exists\./)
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
// Retargeted in gate round 3 (Design A): it now reaches "Tunnel or route fault" (report and recheck).
test('a running dependent left in an old Gluetun namespace by an in-place Gluetun start reaches "Tunnel or route fault"', () => {
  const l = flat(stackFix('Tunnel or route fault.'))
  assert.match(l, /Use this bullet when[^.]*(ns\/net|namespace|StartedAt|started before|stranded)/)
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
// Retargeted in gate round 3 (Design A): "Tunnel or route fault" replaces the ladder as the trigger.
test('"stranded" is defined once, in Safe, and "Tunnel or route fault" points at that definition', () => {
  const defs = [...skill.matchAll(/`\.State\.StartedAt` is earlier than/g)]
  assert.equal(defs.length, 1, `${defs.length} statements of the stranded compare, not 1`)
  assert.match(defOf('Safe:'), /a running dependent whose `\.State\.StartedAt` is earlier than Gluetun's `\.State\.StartedAt` is stranded in an old namespace/)
  const l = flat(stackFix('Tunnel or route fault.'))
  assert.match(l, /offline or stranded, as Step 1 defines them/)
  assert.doesNotMatch(l, /StartedAt` is earlier than/, 'the bullet restates the stranded rule instead of pointing at Step 1')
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
// Retargeted and promoted in gate round 3 (Design A): ladder step 4 is gone. The one call that can leave a
// dependent `created` is the procedure's stopped recreate (or a failed `docker start`, red-team C3), so the
// contract moves there: step e states the outcome of a dependent left `created` or with `State.Error` set.
test('the procedure states the outcome when a call leaves the dependent `created` or with State.Error set', () => {
  const p = flat(procedure())
  assert.match(p, /\*\*e\.\*\* Last, on every path, read the `\.State\.Status`, `\.State\.ExitCode`, and `\.State\.Error` of the dependent/)
  assert.match(p, /If it does not run and is not stopped on purpose, the start failed: for example, the stopped recreate of step b left it `created`, or a `docker start` failed and set `State\.Error`\./)
  assert.match(p, /A `docker stop` does not change a `created` container, and no call makes a container stopped on purpose without a start\. So make no other call on it\./)
  // Updated in gate round 4: the watchdog hand-off is now on a route that the procedure proved before the write.
  assert.match(p, /Keep the marker open, write the state into it, and put the item first in the report\. The watchdog can bring the dependent up once Gluetun is healthy and no pause file exists\. It then starts on the Gluetun namespace, a route that this procedure proved before the write: step b writes only after the route read gave `service:<gluetun service>`, and starts only on `container:<current Gluetun ID>`\. The outcome is "not started"\./)
})

// --- Gate round 3 rework: the watchdog owns Gluetun recovery (Design A) -------
//
// The owner's decisions of 2026-12-02: the NAS watchdog owns Gluetun recovery,
// and the port or preset probe goes. The audit detects, stops a dependent on a
// Leak, and starts its own leak-stopped dependents only through "Start a Gluetun
// dependent safely". Why: two controllers (the audit's prose ladder and the
// watchdog's code) wrote to one namespace group, and each gate round found a
// compose state that the prose did not predict (`--no-deps`, a moved image tag,
// a partial `up` that leaves a member `created`). Measured with Compose 2.20.1 in
// docker:dind by the gate-round-3 red team: `docker stop` on a `created`
// dependent returns 0 and leaves it `created`, and a `docker start` that fails
// after `up --no-start` leaves it `created` with exit 128 and `State.Error` set;
// the watchdog treats both as failed and brings them up. A pass proves only that
// the skill text states these rules, not that they hold on the live stack.

test('design A: no `docker start`, `docker restart`, or compose `up` on the Gluetun service, outside the procedure\'s stopped recreate and its dry run', () => {
  const allowed = [
    '`docker compose -p <project> -f <files> up --dry-run --no-start --pull never <gluetun service> <dependent service>`',
    '`docker compose -p <project> -f <files> up --no-start --pull never <gluetun service> <dependent service>`',
  ]
  // Every backticked compose `up` that names Gluetun is one of the two procedure forms, and both sit in the procedure.
  let ups = 0
  // A compose call span starts with `docker compose` or with `up`; prose between two spans is not a call.
  for (const m of skill.matchAll(/`(?:docker compose |up )[^`\n]*`/g)) {
    if (!/\bup\b/.test(m[0]) || !/gluetun/i.test(m[0])) continue
    ups++
    assert.ok(allowed.includes(m[0]), `a compose up on the Gluetun service outside the procedure: ${m[0]}`)
  }
  assert.equal(ups, 2, `${ups} compose ups name Gluetun, not 2 (the dry run and the stopped recreate)`)
  for (const a of allowed) assert.ok(procedure().includes(a), `the procedure lacks ${a}`)
  // No backticked `docker start` or `docker restart` names Gluetun.
  for (const m of skill.matchAll(/`docker (?:start|restart)[^`]*`/g)) assert.doesNotMatch(m[0], /gluetun/i, `a Gluetun start or restart: ${m[0]}`)
  // In prose, "start/restart/recreate ... Gluetun" appears only as a ban ("never", "not") or a counterfactual ("would").
  let verbs = 0
  for (const m of flat(skill).matchAll(/\b(?:start|restart|recreate)s?(?:, (?:restarts?|recreates?),?)*(?: or (?:restarts?|recreates?))? Gluetun\b/gi)) {
    verbs++
    const before = flat(skill).slice(Math.max(0, m.index - 30), m.index)
    assert.match(before, /\b(never|not|would)\b/i, `the skill tells the agent to start, restart, or recreate Gluetun: ...${before}${m[0]}`)
  }
  assert.ok(verbs >= 3, `only ${verbs} Gluetun start bans found; the scan is not seeing them`)
  assert.doesNotMatch(skill, /docker restart[^`]*gluetun|--no-deps --pull never <gluetun service>|up -d --force-recreate/i)
})

test('design A: the VPN ladder, the port or preset probe, and the server-list refresh are gone, and the skill edits no compose or .env file', () => {
  assert.doesNotMatch(skill, /VPN ladder|ladder step|preset|candidate value|server-list refresh|refresh the server list|port key/i)
  assert.match(hardLimit('Outside the stack, and host-level changes.'), /It edits no compose file and no `\.env` file/)
  assert.match(stackRows().Gluetun.use, /The audit never starts, restarts, or recreates it: the watchdog of the VPN project owns its recovery\./)
})

test('design A: a leak stop leaves the dependent stopped on purpose, which the watchdog leaves alone, and any other stopped state is the watchdog\'s', () => {
  const p = (flat(stackFixes()).match(/\*\*Stopped on purpose\.\*\*[^*]*/) ?? [''])[0]
  // Updated in gate round 5: a stop usually leaves it so, and the standing stop rule reads the state back.
  assert.match(p, /A `docker stop` of a running container usually leaves it so, and the standing stop rule reads the state back\./)
  assert.match(p, /The watchdog uses the same rule: it leaves such a container stopped, and it brings up a Gluetun or a dependent that is stopped in any other way, for example one that is `created`, or one with `State\.Error` set\./)
  // The standing stop rule is a plain `docker stop`.
  assert.match(flat(stackFixes()), /stop that dependent at once \(`docker stop`\) and open its marker/)
})

test('design A: Step 3 reads the watchdog log and its state files, and Step 1 records where they are', () => {
  assert.match(flat(section('Step 3')), /Also read its state files: the attempt count and the time of the next attempt for each container\./)
  assert.match(flat(section('Step 1')), /its pause file, its log, and its state files/)
})

test('design A: the report puts a failed start and a check still down first, with what the watchdog shows', () => {
  const s7 = flat(section('Step 7'))
  assert.match(s7, /2\. A call of "Start a Gluetun dependent safely" ended in a failed start \(its step e\): the state of the dependent, and that the watchdog can bring it up outside the audit\./)
  assert.match(s7, /3\. A check of "Tunnel or route fault" is still a fault at the end of the run: what the watchdog log and state files show, and when its next attempt is due\./)
  inOrder(s7, ['A dependent (qBittorrent or SABnzbd) is still stopped by the audit', 'ended in a failed start', 'is still a fault at the end of the run', 'The leak check gave cannot evaluate', 'Then give the result in one sentence'], 'Step 7')
})

test('design A: the pause file is never held while the watchdog must act', () => {
  const sf = flat(stackFixes())
  // Updated in gate round 4: the pause starts before step b's reads, not before its first write.
  assert.match(sf, /create the pause file right before the reads of step b of each call of "Start a Gluetun dependent safely" \(the route read, the `NetworkMode` and Gluetun ID reads, and the dry run\), so that the reads that gate a write and the write run under one pause\./)
  // Updated in gate round 5: a pause file that this run did not create is checked before the create.
  assert.match(sf, /Delete the pause file that this run created when that call ends, on every exit path\./)
  assert.match(flat(stackFix('Tunnel or route fault.')), /Make sure that no pause file of this run exists, so that the watchdog can act\./)
  assert.doesNotMatch(sf, /before the first stack fix|through the queue and library fixes/)
})

// --- Tester, gate round 4: the hand-off from the procedure to the watchdog ----
//
// Design A makes the watchdog the second actor on every dependent the audit
// leaves behind. The skill's own model of the watchdog ("Stopped on purpose."):
// it leaves an `exited` 0/137/143 container alone, and it brings up any other
// stopped container, a `created` one included. So every state the procedure can
// end in is also an instruction to the watchdog. These tests trace those states.

const procStep = (letter) => {
  const p = flat(procedure())
  const at = p.indexOf(`**${letter}.**`)
  assert.ok(at >= 0, `the procedure has no step ${letter}`)
  const next = p.indexOf('**', at + 6)
  return p.slice(at, next > at ? next : undefined)
}

// DEFECT PROOF. Path: a leak stop leaves qBittorrent `exited` 137 (measured on
// lscr.io/linuxserver/qbittorrent and linuxserver/sabnzbd: `docker stop` times
// out under s6 and ends in SIGKILL; both read exited, ExitCode 137, State.Error
// empty), which the watchdog leaves alone. Then step b finds NetworkMode not on
// the current Gluetun, the dry run names no Gluetun change, and the stopped
// recreate runs. The recreated container is `created`. If compose resolved the
// dependent's network_mode to anything but the Gluetun namespace (a user edit
// to `host`, a bridge network, another container), step b reads NetworkMode
// again, finds it "still not", and does not start it. Step e then reads a
// container that "does not run and is not stopped on purpose" and hands it to
// the watchdog, which, by the skill's own model, brings a `created` dependent
// up once the pause file is gone: the dependent the audit refused to start for
// its route runs on that route, until the next audit's marker bullet catches it.
// Same defect class as rounds 1-3: an audit call moves a container into a state
// where the other actor does what the audit refused. Invariant: the audit never
// hands the watchdog a dependent whose route it judged not Safe. Two fixes pass
// this test: gate the recreate on the planned route (for example the
// `network_mode` from `docker compose config` is `service:<gluetun service>`),
// or keep step e's hand-off away from the step b "still not" branch and state
// what stops the watchdog from starting that container.
test('the procedure never hands the watchdog a recreated dependent whose route it refused to start', () => {
  const b = procStep('b')
  const e = procStep('e')
  const stopped = (flat(stackFixes()).match(/\*\*Stopped on purpose\.\*\*[^*]*/) ?? [''])[0]
  // Premises, read from the text, so the test fails loudly if the path itself goes away.
  assert.match(stopped, /it brings up a Gluetun or a dependent that is stopped in any other way, for example one that is `created`/, 'premise: the watchdog model no longer starts a `created` dependent')
  const realUp = b.indexOf('`docker compose -p <project> -f <files> up --no-start')
  assert.ok(realUp >= 0, 'premise: step b has no stopped recreate')
  const stillNot = b.slice(b.indexOf('If it is still not', realUp))
  assert.ok(stillNot.length > 'If it is still not'.length && b.indexOf('If it is still not', realUp) > realUp, 'premise: step b has no "still not" branch after the stopped recreate')
  assert.match(stillNot, /do not start it/, 'premise: the "still not" branch no longer refuses the start')
  assert.match(e, /on every path/, 'premise: step e no longer runs on every path')
  // The requirement. Tightened in gate round 4, as the bdfl ruled: only a real route gate passes, not
  // wording. Step b must hold a filtered compose `config` read of the dependent's `network_mode` that
  // passes only on `service:<gluetun service>`, placed before the dry run and before the real `up --no-start`.
  const dryRun = b.indexOf('`docker compose -p <project> -f <files> up --dry-run --no-start')
  assert.ok(dryRun >= 0 && dryRun < realUp, 'premise: step b has no dry run before the stopped recreate')
  const gateRead = b.indexOf('`docker compose -p <project> -f <files> config --format json | python3 -c \'import json,sys; print(json.load(sys.stdin)["services"]["<dependent service>"]["network_mode"])\'`')
  const passRule = b.indexOf('Only an exit code of 0 and a value of exactly `service:<gluetun service>` pass')
  const refuse = b.indexOf('do not run the dry run or the recreate')
  const routeGatedBeforeRecreate = gateRead >= 0 && passRule > gateRead && refuse > passRule && refuse < dryRun
  assert.ok(routeGatedBeforeRecreate,
    'step b can leave a misrouted dependent `created` ("If it is still not, do not start it"), and step e hands every ' +
    '`created` dependent to the watchdog, which starts it: the audit refuses the start and the watchdog makes it.\n' +
    `step b, after the recreate: "${stillNot.slice(0, 220)}"\nstep e: "${e.slice(0, 400)}"`)
})

// Measured, not inferred: see the defect proof above. The leak stop must read as
// stopped on purpose for the watchdog to leave a leaking dependent down; a
// `docker stop` that hits the 10-second timeout ends in 137, so 137 must stay in the set.
test('the stopped-on-purpose set holds 137, the exit code of a timed-out `docker stop` on the linuxserver dependents', () => {
  const stopped = (flat(stackFixes()).match(/\*\*Stopped on purpose\.\*\*[^*]*/) ?? [''])[0]
  assert.match(stopped, /its status is `exited`, its `ExitCode` is 0, 137, or 143, and its `State\.Error` is empty/)
})

// PROPOSED CONTRACT (not a defect proof). The pause file is created "right before
// the first write" of a procedure call, so step a's Gluetun-side check, step b's
// NetworkMode and Gluetun ID reads, and the dry run all happen while the watchdog
// may act. A watchdog recreate or restart of Gluetun between the dry run and the
// real `up` makes the dry run stale, and the gate exists only because the real
// `up` must match it. Step c's check catches a stranded start, but not a Gluetun
// left `created` by an `up --no-start` that met a half-done watchdog recreate.
// One way: create the pause file before the first read that gates a write (the
// step b reads and the dry run), and delete it on every exit path as now.
// Promoted in gate round 4 (bdfl item 4).
test('the pause file covers the reads and the dry run that gate the procedure\'s writes', () => {
  assert.match(flat(stackFixes()), /create the pause file (right )?before (the reads of step b|step b|the dry run)/)
})

// PROPOSED CONTRACT (not a defect proof). "Tunnel or route fault" step 3 makes
// sure that no pause file "of this run" exists, then waits up to 3 rechecks for
// the watchdog. A pause file of another tool (update-homelab mid-run, or a stale
// one) also stops the watchdog, so the audit waits about 15 minutes for a repair
// that cannot come, and the report does not say why. One way: read whether any
// pause file exists in step 3; if one exists that this run did not create, report
// it (with its age) and skip the rechecks.
// Promoted in gate round 4 (bdfl item 5).
test('"Tunnel or route fault" reports a pause file this run did not create instead of waiting on a paused watchdog', () => {
  assert.match(flat(stackFix('Tunnel or route fault.')), /pause file (that|which) this run did not create|pause file of another (tool|run)/)
  assert.match(flat(stackFix('Tunnel or route fault.')), /If there is a pause file that this run did not create, the watchdog cannot act: put it first in the report, with its age, and skip step 4\./)
})

// --- Gate round 4 rework: one invariant for every audit write -----------------
//
// The bdfl's invariant (round 4): the audit makes no write that leaves a
// dependent in a state the watchdog would start, unless the audit has already
// proven the route the dependent would have once started. Measured with Compose
// 2.20.1 in docker:dind (proof-r5): `config --format json` exists; piped into the
// step b filter it prints `service:owner` for `network_mode: service:owner`,
// `host` for `network_mode: host`, and exits 1 with KeyError for a service on a
// named bridge network, for a service with no network key, and for an unknown
// service; a failed compose read exits 1; the unfiltered output holds a planted
// environment secret and the filtered output does not; no container changed.
// A pass proves only that the skill text states these rules.

test('round 4, item 1: the invariant is stated once, in the skill\'s own words', () => {
  const inv = 'The audit makes no write that leaves a dependent in a state the watchdog would start, unless the audit has already proven the route the dependent would have once started.'
  assert.equal(skill.split(inv).length - 1, 1, 'the invariant is not stated exactly once')
  assert.ok(flat(stackFixes()).includes(inv), 'the invariant is not in "Stack fixes"')
})

test('round 4, item 1: step b makes no write (no start, no dry run, no recreate) when the route read fails or is not exactly the Gluetun service', () => {
  const p = flat(procedure())
  assert.match(p, /If the read fails, its output cannot be parsed, the `network_mode` key is missing, or the value is anything else, make no write: do not start the dependent, and do not run the dry run or the recreate\. Keep the dependent stopped\. This branch makes no write, so a dependent that `docker stop` left stopped on purpose stays so, and the watchdog leaves it alone\. Keep the marker open, put it under "Needs your decision" as a compose routing fault, and end the procedure\. The outcome is "not started"\./)
  assert.match(p, /The read prints one value, and the unfiltered output is never printed, saved, or logged\./)
  // The route read comes before every write of step b: the `docker start`, the dry run, and the stopped recreate.
  // The watchdog brings a dependent up through compose, so the compose route is the one a watchdog start gives it.
  inOrder(p, ['First read the route that compose gives the dependent', 'config --format json', 'make no write: do not start the dependent', 'start the dependent with `docker start`', 'up --dry-run --no-start', 'up --no-start --pull never'], 'procedure step b')
  assert.match(p, /The watchdog brings a dependent up through compose, so this is the route that the dependent gets if the watchdog starts it\./)
})

// Updated in gate round 5: the pin scans the whole text of both skills, prose and
// fenced blocks included, not only backtick spans. A compose call is the word
// `compose` (or `docker compose`, `docker-compose`), then any flags, placeholders,
// `...`, or file names, then the subcommand. `convert` is an alias of `config` and
// prints the same full config. Every such call must be the one filtered form.
const FILTERED_ROUTE_READ = 'docker compose -p <project> -f <files> config --format json | python3 -c \'import json,sys; print(json.load(sys.stdin)["services"]["<dependent service>"]["network_mode"])\'`'
const COMPOSE_CONFIG_CALL = /\b(?:docker[ -])?compose(?:\s+(?:--?[A-Za-z][\w-]*(?:=\S+)?|<[^>\n]*>|\S*\.\.\.\S*|…|\S+\.ya?ml))*\s+(?:config|convert)\b/gi

test('round 4, owner rule: every compose `config` call in either skill is filtered to one value, and none prints the full config', () => {
  let seen = 0
  for (const [name, text] of [['audit-media', skill], ['update-homelab', homelab]]) {
    for (const m of text.matchAll(COMPOSE_CONFIG_CALL)) {
      seen++
      const at = text.slice(m.index, m.index + 200)
      assert.ok(text.startsWith(FILTERED_ROUTE_READ, m.index),
        `${name}: a compose config or convert call that is not the one filtered form prints the VPN login: ${JSON.stringify(at)}`)
    }
  }
  assert.equal(seen, 1, `${seen} compose config or convert calls found, not 1 (the step b route read)`)
  // The matcher itself: each form that the red team planted is a match, and is not the filtered form.
  for (const bad of ['```sh\ndocker compose -p <project> -f <files> config\n```', '`docker compose ... convert`', 'run docker compose config', 'docker compose -p <project> -f <files> config --hash', 'docker-compose -f compose.yml config']) {
    const hits = [...bad.matchAll(COMPOSE_CONFIG_CALL)]
    assert.equal(hits.length, 1, `the matcher misses: ${bad}`)
    assert.ok(!bad.startsWith(FILTERED_ROUTE_READ, hits[0].index), `the matcher accepts: ${bad}`)
  }
  assert.match(flat(section('Step 1')), /Never print, save, or log that full JSON: it holds the VPN login too\./)
})

test('round 4, item 3: a dependent that the kill-switch probe stopped is not started again, because the Gluetun-side check does not run the probe', () => {
  const sf = flat(stackFixes())
  assert.match(sf, /The marker records the trigger: the `NetworkMode`, an equal IP family, or the kill-switch probe\./)
  const a = flat(procedure()).match(/\*\*a\.\*\*[^*]*/)[0]
  // Updated in gate round 5: the kill-switch refusal is one case of the start cap (condition 1).
  assert.match(a, /If any open marker of the dependent holds the note "stopped again by the procedure", or has a trigger that is the kill-switch probe, missing \(no trigger\), or unreadable, do not start it\. The audit starts a dependent at most once per open marker, and the Gluetun-side check does not run the kill-switch probe\. Keep the marker open, put it under "Needs your decision" with the recorded trigger, and end the procedure\. The outcome is "not started"\./)
  // The premise: the Gluetun-side check really excludes the probe.
  assert.match(sf, /The kill-switch part of Safe and of Unproven does not apply either: the probe runs inside a dependent/)
})

test('round 4, item 7: the cannot-evaluate leak check and the Step 6 recheck name each dependent, not only qBittorrent', () => {
  assert.match(flat(section('Step 1')), /If the leak check cannot be evaluated, do not stop a running dependent\./)
  assert.doesNotMatch(flat(section('Step 1')), /If the leak check cannot be evaluated, do not stop qBittorrent/)
  const s6 = flat(section('Step 6'))
  assert.match(s6, /12\. After the early write, do the checks of the rows that read a stopped dependent \(qBittorrent or SABnzbd\) again when that dependent runs again\./)
  assert.doesNotMatch(s6, /rows that read qBittorrent again when qBittorrent runs again/)
})

// --- Gate round 5 (tester): the route gate's shape, and the gaps left ---------
//
// Measured with Compose 2.20.1 in docker:dind (tester round 5, t5probe): the
// step b read passes on `network_mode: "service:gluetun"`, and on
// "service:${VPN_SVC:-gluetun}" when the variable is unset. It refuses
// `container:<name>` (value differs), a service under an inactive profile
// (KeyError), a variable that names a missing service (compose fails, empty
// stdin), and an unset required variable (compose exits 1). Compose stderr held
// no secret in any case; the unfiltered config held the env_file secret. A
// `docker stop` of a busybox service with a TERM trap left `exited 0`, no error.
// A pass proves only that the skill text states these rules.

test('the route read and the compose calls of step b use the same two service placeholders', () => {
  const b = flat(procedure()).match(/\*\*b\.\*\*.*?(?=\*\*c\.\*\*)/)[0]
  // The read names the dependent; the pass value names Gluetun. Both must be the
  // services that the dry run and the stopped recreate name, or the gate proves a
  // different service's route than the one the write changes.
  assert.ok(b.includes('["services"]["<dependent service>"]["network_mode"]'), 'the route read does not read <dependent service>')
  assert.ok(b.includes('exactly `service:<gluetun service>` pass'), 'the pass value does not name <gluetun service>')
  for (const call of ['up --dry-run --no-start --pull never <gluetun service> <dependent service>`', 'up --no-start --pull never <gluetun service> <dependent service>`']) {
    assert.ok(b.includes(call), `step b lacks "${call}"`)
  }
  assert.doesNotMatch(b, /<(gluetun|vpn|dependent)[ _-]?(svc|name|container)>/i, 'step b uses a second spelling of a service placeholder')
})

// Gap: the procedure creates the pause file and deletes it "when that call
// ends". It does not say what to do when a pause file already exists, for
// example while update-homelab updates the VPN project. "Create" is then a
// no-op, and the delete at the end removes the other tool's pause file in the
// middle of its update, so the watchdog can act on Gluetun while it is being
// recreated. Line 88 says the run deletes only the pause file that it created,
// but the procedure text does not apply that to an existing file. "Tunnel or
// route fault" step 3 handles a foreign pause file; the procedure does not.
// One way: in step b, if a pause file exists that this run did not create,
// make no write and no delete, report it first, and the outcome is "not started".
// Promoted in gate round 5 (condition 2).
test('the procedure neither runs under nor deletes a pause file that this run did not create', () => {
  const p = flat(procedure()) + ' ' + flat(stackFixes()).slice(0, flat(stackFixes()).indexOf('**The standing stop rule.**'))
  assert.match(p, /(a|the) pause file (already )?exists[^.]*(this run did not create|before)[^.]*\./)
  assert.match(p, /(do not|never) delete (it|a pause file that this run did not create)/)
})

// Gap: the round-4 invariant ("no write leaves a dependent in a state the
// watchdog would start, unless its route is proven") rests, for the standing
// stop rule, on the sentence "A `docker stop` of a running container leaves it
// so". Nothing reads the state back after that stop. If the app exits with a
// code other than 0, 137, or 143, or the stop sets State.Error, the watchdog
// (autoheal.sh job 2, line 201) brings the leak-stopped dependent up through
// compose. When the Leak came from the compose route itself (for example
// `network_mode: host`), that start leaks again. Step e reads the state back
// after step c's stop; the standing stop rule has no such read.
// One way: after each standing-stop `docker stop`, read Status, ExitCode, and
// Error; if it is not stopped on purpose, put it first in the report.
// Promoted in gate round 5 (condition 3).
test('the standing stop rule reads the state back and reports a stop that the watchdog would undo', () => {
  const rule = flat(stackFixes()).match(/\*\*The standing stop rule\.\*\*.*?(?=\*\*Stopped on purpose\.\*\*)/)[0]
  assert.match(rule, /\.State\.(Status|ExitCode)/)
  assert.match(rule, /not stopped on purpose[^.]*(first in the report|Needs your decision)/)
})

// Gap: step a refuses a start only when the recorded trigger IS the kill-switch
// probe. A marker with no trigger, or one that cannot be read, passes step a,
// so a probe-found leak whose marker lost its trigger is started again. Every
// other unreadable value in this procedure fails closed.
// Promoted in gate round 5 (condition 1).
test('an open marker with no readable trigger is not started, like one whose trigger is the kill-switch probe', () => {
  const a = flat(procedure()).match(/\*\*a\.\*\*.*?(?=\*\*b\.\*\*)/)[0]
  assert.match(a, /(no trigger|trigger (is missing|cannot be read))[^.]*do not start/)
})

// Gap (round-4 item 6 leftover): Step 7 asked for each "stale pause file" that
// the watchdog log shows. The log records runs, not files: each paused run,
// and since 2026-12-02 an alert in place of the paused line when the pause
// file is older than the watchdog's limit. One way: report the paused runs
// the log shows and the pause file's age.
// Promoted in gate round 5 (condition 4).
test('the Step 7 report asks only for what the watchdog log shows (paused runs and alerts), not a "stale" pause file', () => {
  assert.doesNotMatch(flat(section('Step 7')), /stale pause file that it shows/)
})

// --- Gate round 5 conditions ----------------------------------------------------
//
// Condition 1 caps automatic starts at one per open marker: step c writes a note
// and the failed check's result next to its stop time, and step a refuses a
// marker with that note, or with a trigger that is the kill-switch probe,
// missing, or unreadable. Condition 2 handles a pause file that another tool
// created. Condition 3 reads the state back after each standing stop. Condition 4
// fixes the Step 7 line. A pass proves only that the skill text states these rules.

const stepA = () => flat(procedure()).match(/\*\*a\.\*\*.*?(?=\*\*b\.\*\*)/)[0]
const capRefusal = (a) => a.match(/If any open marker of the dependent holds[^.]*do not start it\./)[0]
const capOutcome = /Keep the marker open, put it under "Needs your decision" with the recorded trigger, and end the procedure\. The outcome is "not started"\./

test('round 5, condition 1: step a refuses a dependent whose open marker holds the note "stopped again by the procedure"', () => {
  const a = stepA()
  assert.match(capRefusal(a), /holds the note "stopped again by the procedure"/)
  assert.match(a, /The audit starts a dependent at most once per open marker/)
  assert.match(a, capOutcome)
})

test('round 5, condition 1: step a refuses a dependent whose open marker has the kill-switch probe as its trigger', () => {
  const a = stepA()
  assert.match(capRefusal(a), /has a trigger that is the kill-switch probe/)
  assert.match(a, /the Gluetun-side check does not run the kill-switch probe/)
  assert.match(a, capOutcome)
})

test('round 5, condition 1: step a refuses a dependent whose open marker has no trigger', () => {
  const a = stepA()
  assert.match(capRefusal(a), /has a trigger that is [^.]*missing \(no trigger\)/)
  assert.match(a, capOutcome)
})

test('round 5, condition 1: step a refuses a dependent whose open marker has a trigger that cannot be read', () => {
  const a = stepA()
  assert.match(capRefusal(a), /has a trigger that is [^.]*, or unreadable, do not start it\./)
  assert.match(a, capOutcome)
})

test('round 5, condition 1: step c writes "stopped again by the procedure" and the failed check\'s result next to its stop time', () => {
  const c = flat(procedure()).match(/\*\*c\.\*\*.*?(?=\*\*d\.\*\*)/)[0]
  assert.match(c, /Next to the stop time, write the note "stopped again by the procedure" and the result of the failed dependent-side check: the Leak trigger \(the `NetworkMode`, an equal IP family, or the kill-switch probe\), or "cannot evaluate"\./)
  inOrder(c, ['to undo this start', 'as its stop time', 'stopped again by the procedure', 'The outcome is "stopped again"'], 'procedure step c')
  // The note is the same string that step a refuses on.
  assert.match(stepA(), /holds the note "stopped again by the procedure"/)
})

test('round 5, condition 2: the pause paragraph checks for a pause file that this run did not create before it creates one', () => {
  const sf = flat(stackFixes())
  assert.match(sf, /Before you create it, look for a pause file\. If a pause file already exists that this run did not create, make no write: do not create the pause file, and do not delete it\. Put it first in the report, with its age, and end the procedure\. The outcome is "not started"\./)
  inOrder(sf, ['create the pause file right before the reads of step b', 'If a pause file already exists that this run did not create', 'Delete the pause file that this run created when that call ends'], 'the pause paragraph')
})

test('round 5, condition 3: each standing stop, the early write included, is read back with docker inspect --format', () => {
  const rule = flat(stackFixes()).match(/\*\*The standing stop rule\.\*\*.*?(?=\*\*Stopped on purpose\.\*\*)/)[0]
  assert.match(rule, /After each such `docker stop`, the early write in Step 1 included, read the `\.State\.Status`, `\.State\.ExitCode`, and `\.State\.Error` of the dependent, each with `docker inspect --format`\. If it is not stopped on purpose, put it first in the report, and say that the watchdog will bring it up through compose\./)
  assert.match(flat(stackFixes()), /A `docker stop` of a running container usually leaves it so, and the standing stop rule reads the state back\./)
  assert.doesNotMatch(skill, /A `docker stop` of a running container leaves it so\./)
})

test('round 5, condition 4: Step 7 Stack health asks for paused runs and the age of a pause file that exists now', () => {
  assert.match(flat(section('Step 7')), /If Step 3 read a watchdog log, give each restart, recreate, or paused run that it shows since the last audit, and the age of any pause file that exists now\./)
})

// Follow-up to PR #111: Step 3 reads the watchdog log for the same paused runs that Step 7 reports.
test('Step 3 reads the watchdog log for paused runs, not a stale pause file, like Step 7', () => {
  const s3 = flat(section('Step 3'))
  assert.match(s3, /each restart or recreate of Gluetun or of a dependent that it did, each paused run\b/)
  assert.doesNotMatch(s3, /each stale pause file/)
})

// Since 2026-12-02 the watchdog logs an alert when a pause file is older than its limit. The bdfl
// ruling on PR #112: report those alerts in Step 3 and Step 7 together, in generic words, so the
// skill does not depend on the exact log token.
test('Step 3 reads each alert that the watchdog logged about a stale pause file', () => {
  assert.match(flat(section('Step 3')), /read the last 50 lines of its log as a read-only health input: each restart or recreate of Gluetun or of a dependent that it did, each paused run, and each alert that the watchdog logged about a stale pause file\./)
})

test('Step 7 Stack health gives each alert that the watchdog logged about a stale pause file since the last audit', () => {
  assert.match(flat(section('Step 7')), /Also give each alert that the watchdog logged about a stale pause file since the last audit\./)
})

test('Step 3 and Step 7 name the stale pause-file alert with one phrase, and no skill names the log token', () => {
  const phrases = (s) => [...flat(s).matchAll(/\beach [^,.;:]*?\bstale pause file\b/g)].map((m) => m[0])
  const s3 = phrases(section('Step 3'))
  assert.ok(s3.length > 0, 'Step 3 names no stale pause-file alert')
  assert.deepEqual(phrases(section('Step 7')), s3, 'Step 3 and Step 7 name the stale pause-file alert differently')
  for (const [name, text] of [['audit-media', skill], ['update-homelab', homelab]]) {
    assert.doesNotMatch(text, /PAUSE-STALE/i, `${name} names the watchdog's log token`)
  }
})

// Tester pass on PR #113: the alert is the only new thing the watchdog does with
// a stale pause file. Both skills say that it does not clear one. A sentence that
// says it deletes, clears, or expires one, next to the new alert text, must fail
// the suite: before this guard only the exact-sentence pins caught it.
test('no skill says that the watchdog deletes, clears, or expires a pause file', () => {
  for (const [name, text] of [['audit-media', skill], ['update-homelab', homelab]]) {
    assert.doesNotMatch(flat(text), /watchdog (then )?(deletes|clears|removes|expires|cleans up)[^.]*pause file/i, `${name} says the watchdog removes a pause file`)
    assert.doesNotMatch(flat(text), /pause file[^.]*(is deleted|is cleared|is removed|expires) by the watchdog/i, `${name} says the watchdog removes a pause file`)
  }
})

// PROPOSED CONTRACT (not a defect proof; tester pass on PR #113). The watchdog
// logs the stale pause-file alert on every run while the file stays, not once.
// Step 7 says "give each alert ... since the last audit", so a pause file that
// stays stale for a day gives one report line per watchdog run. One way: give
// the count of these alerts and the times of the first and the last one.
test('PROPOSED CONTRACT: Step 7 sums the repeated stale pause-file alerts (count, first and last time) and does not list each one', { todo: true }, () => {
  assert.match(flat(section('Step 7')), /(count|number) of[^.]*alerts?[^.]*stale pause file|alerts?[^.]*stale pause file[^.]*(first and (the )?last|count)/)
})

// PROPOSED CONTRACT (not a defect proof; tester pass on PR #113). Step 3 reads
// only the last 50 lines of the watchdog log, but Step 7 reports what the log
// shows "since the last audit". Audits are days apart, and a stale pause file
// adds one alert line per watchdog run, so 50 lines can end long after the last
// audit. A restart before the window, or the first alert, is then not reported,
// and the report does not say that the window was short. One way: read the log
// back to the time of the last audit, or report the time of the oldest line read.
test('PROPOSED CONTRACT: the watchdog log that Step 3 reads covers the time since the last audit, or the report gives the time of its oldest line', { todo: true }, () => {
  assert.match(flat(section('Step 3')), /watchdog[^.]*log[^.]*(since the (time of the )?last audit|back to the (time of the )?last audit|oldest line)/)
})

// --- Better copy of a movie (the `upgraded` delete) ---------------------------
//
// Radarr deletes the old movie file when Manual Import brings in a better one,
// so this import is a delete of a library video. These tests pin that the
// delete sits in the closed list and in "The only copy", that every check runs
// before the import, and that a failed upgrade with no recycle bin never
// deletes the only copy left. A pass proves only that the text states these
// rules. It does not prove the Radarr quality-order or Manual Import behavior.

// Updated for episodes: the rule is "Better copy of a movie or episode" now.
const betterCopy = () => queueFix('Better copy of a movie or episode.')

test('the `upgraded` delete is case (c) of "The only copy", and its checks run before the import', () => {
  const only = hardLimit('The only copy.')
  // Updated for episodes: case (c) covers Sonarr Manual Import too.
  assert.match(only, /\(c\) `upgraded`: a better copy of the same movie or episode passes every check in "Better copy of a movie or episode" in "Queue fixes"/)
  assert.match(only, /Those checks run before the import, because Sonarr and Radarr delete the old file when they import the new one/)
  const row = subsection(act(), 'The deletes this skill can do').split('\n').find((l) => l.startsWith('| `upgraded` |'))
  assert.ok(row, 'no `upgraded` row in the delete list')
  // Updated for episodes: the row names Sonarr too.
  assert.match(row, /Old file of a movie or episode that a better copy replaced through Sonarr or Radarr Manual Import/)
  // Updated for the recycle-bin requirement: an upgrade imports only with a recycle bin, so no permanent delete is left.
  assert.match(row, /\(goes to the recycle bin\)/)
  assert.doesNotMatch(row, /permanent delete/)
})

test('better copy: every condition is stated, and the quality comes from records, not the release name', () => {
  const b = betterCopy()
  // Updated for episodes and the upgrade definition: same or higher quality, from the movie or episode file record.
  assert.match(b, /A download for a movie or an episode that already has a file replaces that file only when it is an upgrade\. It is an upgrade when all of these are true/)
  assert.match(b, /quality is the same as or higher than the quality of the current file, in the order of the quality profile of the item/)
  assert.match(b, /new quality from the Manual Import preview or the parse API, and the old quality from the movie file or episode file record/)
  assert.match(b, /A release name alone is not evidence/)
  // Updated for episodes: the runtime comes from Sonarr or Radarr.
  assert.match(b, /The title and year agree, and the ffprobe runtime is within 25% of the Sonarr or Radarr metadata runtime/)
  assert.match(b, /ffprobe shows a real video of normal length, with audio in the original language/)
  assert.match(b, /If the current file has English subtitles, the new file has them too, embedded or as an English sidecar in the download/)
  // Updated for the resume point: it is no check of the upgrade definition; it holds the import and never blocklists.
  // Updated for round 3: the Infuse-over-SMB stop is class (d); a resume point or a session is a `resume-point` deferral.
  assert.match(b, /Before the import, the resume-point rule must pass, with any standing answer applied\. If the Infuse-over-SMB stop applies and no standing answer names upgrades, route the item as class \(d\)\. If a Jellyfin resume point or a playing session blocks it, defer it under class \(a\) with `resume-point`\. A failed read defers it with `api-read-failed`\. A resume point never blocklists a release\./)
  assert.match(b, /`upgradeAllowed` on and the new quality is `allowed` in it/)
})

test('better copy: "not an upgrade" and "already imported" stay with "Not wanted"', () => {
  assert.match(betterCopy(), /does not apply when the block reason is "not an upgrade" or "already imported": "Not wanted" applies/)
  queueFix('Not wanted.')
})

test('better copy: the record comes first, then a single-file Manual Import, then the queue row goes with no blocklist', () => {
  const b = betterCopy()
  inOrder(b, ['Record the old file first (see "Undo data")', 'Then use Manual Import by download ID, with explicit IDs, for that one file only'], 'better copy')
  // Updated for episodes: Sonarr replaces an episode file the same way.
  assert.match(b, /Sonarr or Radarr replaces the old file \(`upgraded`\)/)
  // A torrent that imported fine keeps seeding: same rule as every other complete torrent.
  assert.match(b, /remove it with `blocklist=false`, and `removeFromClient=false` for a complete torrent/)
  assert.match(b, /In a pack, judge each file by itself, and leave a file that fails/)
  // Updated for the "Not wanted" split: a proven fail goes to "Not wanted"; only cannot-evaluate is held for the user.
  // Updated for packs: only a single-file download goes to "Not wanted"; a pack with an imported file is never blocklisted.
  // Updated for packs and the routing rule: the pack removal keeps the client data, a held file defers the pack, and cannot-evaluate defers under class (a).
  // Updated for round 3: each pack deferral names `pack-partial`, and a cannot-evaluate deferral names `api-read-failed`.
  assert.match(b, /If a check is proven to fail for a single-file download, "Not wanted" applies\. In a pack from which any file was imported, never blocklist the release: remove the queue row with `blocklist=false` and `removeFromClient=false`, and report each file left behind under "Left as is"\. If any file of the pack is held because a check cannot be evaluated, do not remove the queue row: defer the pack under class \(a\) of the routing rule with `pack-partial`\. A pack that is still downloading or still importing is deferred under class \(a\) with `pack-partial` too\. If a check cannot be evaluated, the item stays held: defer it under class \(a\) with `api-read-failed`\. A codec that the bundled ffprobe cannot read is a deferral with the reason code `cannot-probe`\./)
})

// Invariant: with no recycle bin, the old file is gone after the import, so the
// new file is the only copy. A failed Step 6 must never delete it.
// Updated for the recycle-bin requirement: an upgrade never imports without a recycle bin, so the rollback always has the old file.
test('better copy: an upgrade needs a recycle bin, and a failed upgrade rolls back through "Restore from the recycle bin"', () => {
  const b = betterCopy()
  assert.match(b, /An upgrade imports only when Sonarr or Radarr has a recycle bin set\. With none, route the item as class \(c\) of the routing rule\./)
  assert.match(b, /If the new file fails Step 6, run "Restore from the recycle bin" with the delete tag `failed-replacement`\./)
  assert.doesNotMatch(b, /With no recycle bin, the new file is the only copy/)
  const row = subsection(act(), 'The deletes this skill can do').split('\n').find((l) => l.startsWith('| `failed-replacement` |'))
  // Updated for episodes: the rule title names episodes.
  assert.match(row, /"Queue fixes": Better copy of a movie or episode \|/)
})

test('better copy: "Import blocked, identity proven" still imports only into movies with no file, and points to the new rule', () => {
  const b = queueFix('Import blocked, identity proven.')
  // Updated for episodes: an episode that has a file goes to the better-copy rule too.
  assert.match(b, /Import only into episodes or movies that have no file\. For an episode or a movie that has a file, see "Better copy of a movie or episode"\./)
})

test('better copy: the undo row, the Step 6 check, and the report line all name `upgraded`', () => {
  const u = subsection(section('Step 5'), 'Undo data')
  // Updated for the recycle-bin requirement and sidecars: the row records the recycle-bin path of the file and of each sidecar.
  // Updated for round 3: after a rollback, the undo data names the `.audit-<run id>` path after the rename in step a, for the file and each sidecar.
  assert.match(u, /\| `upgraded` replacement \| Old path, size, quality, a short ffprobe summary, the recycle-bin path \(after a rollback, the `\.audit-<run id>` path after the rename in step a\), and the recycle-bin path of each sidecar \(after a rollback, its `\.audit-<run id>` path after the rename in step a\) \|/)
  // Updated for cases (d) and (e): Step 6 checks that the restored old file is back.
  assert.match(flat(section('Step 6')), /After an "only copy" delete, make sure that \(a\) the replacement passed, \(b\) a search started, or \(c\) the `upgraded` file passed\. For \(d\) and \(e\), make sure that the restored old file is back at its old path and is the file of the item that its record names\./)
  assert.match(flat(section('Step 7')), /For each renamed, moved, or upgraded item, say that its played status can reset/)
})

test('better copy: each quoted rule name in the bullet resolves to a heading or a bold rule title', () => {
  const anchors = [
    ...[...skill.matchAll(/^#{2,3} (.+)$/gm)].map((m) => m[1].trim()),
    ...[...skill.matchAll(/^\s*- \*\*([^*]+)\*\*/gm)].map((m) => m[1].trim().replace(/[.:]$/, '')),
  ]
  // Updated for episodes: the rule title is "Better copy of a movie or episode".
  for (const ref of ['Undo data', 'Not wanted', 'Queue fixes', 'Better copy of a movie or episode', 'The only copy']) {
    assert.ok(anchors.includes(ref), `"${ref}" is no heading or bold rule title`)
  }
})

// Regression pin (was a defect proof before 216fe9f). Step 3 says it collects
// what Step 5 uses, and the better-copy rule decides on `upgradeAllowed`, the
// `allowed` qualities of the item's quality profile, and the quality in the movie
// file or episode file record. Without these reads an agent improvises them or
// never gets past "cannot evaluate".
// Tester: renamed (the rule covers episodes now) and the episode file and the
// `allowed` list added, which the old version did not check.
test('Step 3 reads the quality-profile and file-record inputs that "Better copy of a movie or episode" decides on', () => {
  const s3 = flat(section('Step 3'))
  assert.ok(s3.includes('`upgradeAllowed`'), 'Step 3 does not read `upgradeAllowed` of the quality profile')
  assert.ok(s3.includes('`allowed` qualities in profile order'), 'Step 3 does not read the `allowed` qualities in profile order')
  // Updated for the cutoff: the upgrade rule counts a higher quality only when the current file is below the cutoff of the profile.
  assert.match(s3, /its quality profile \(`upgradeAllowed`, the `cutoff`, and the `allowed` qualities in profile order\)/, 'Step 3 does not read the `cutoff` of the quality profile')
  assert.match(betterCopy(), /the current file is below the cutoff of the quality profile/)
  assert.match(s3, /its movie file or episode file record \(quality\)/, 'Step 3 does not read the quality of the current movie or episode file')
})

test('with Infuse over SMB, an upgrade goes under "Needs your decision" like a rename, move, or remux', () => {
  // An upgrade changes the file path just as a rename does, so Infuse loses its progress.
  // The Infuse bullet of the resume-point rule names only rename, move, and remux.
  assert.match(flat(act()), /If Infuse reads the library over SMB, put each rename, move, remux, and upgrade under "Needs your decision"/)
})

// --- Regressed upgrade (the `regressed-upgrade` delete) -----------------------
//
// Sonarr or Radarr can import a file as an upgrade that is worse than the file it
// replaced: a different title, or a file that lost a required or wanted track.
// These tests pin that the skill finds such an import from the history and the
// recycle bin, puts the old file back by the item ID in the history record (never
// by the file name), blocklists the release every time, and maps each reason to
// exactly one block action, the only config writes that "Policy and taste" allows.
// A pass proves only that the text states these rules. It does not prove the
// Sonarr or Radarr history, recycle-bin, release-profile, or parse API behavior.

const regressed = () => queueFix('Regressed upgrade.')

test('regressed upgrade: Step 4 finds it from the Upgrade delete in the history and the old file in the recycle bin', () => {
  const q = subsection(section('Step 4'), 'Queue and downloads')
  assert.match(flat(q), /Examine each Sonarr and Radarr queue item, each torrent, each SABnzbd job, and each import in scope for these faults/)
  const row = q.split('\n').find((l) => l.startsWith('| Regressed upgrade |'))
  assert.ok(row, 'no Regressed upgrade row in "Queue and downloads"')
  assert.match(row, /the Sonarr or Radarr history shows the old file deleted with the reason Upgrade/)
  assert.match(row, /The new file fails a check that the old file, still in the recycle bin, passes/)
  assert.match(row, /not the title \(the runtime is more than 25% different from the metadata runtime while the old runtime is within 25%, or the guard release profile of the item should have blocked the release\)/)
  assert.match(row, /lost audio in the original language, lost English subtitles \(embedded or sidecar\), or lost English audio/)
})

test('regressed upgrade: Step 3 reads the history, the old file in the recycle bin, and the release profiles and custom formats', () => {
  const s3 = flat(section('Step 3'))
  assert.match(s3, /22\. For each import in scope, read the Sonarr or Radarr history of its item/)
  assert.match(s3, /Each `episodeFileDeleted` or `movieFileDeleted` event with the reason Upgrade, and the import event \(`downloadFolderImported`\) that came with it, with its download ID and release name/)
  // Updated for the shared restore: every subtitle sidecar is read, because every one comes back.
  assert.match(s3, /its path in the recycle bin, and the `ffprobe` of item 1 on it, plus every subtitle sidecar next to it/)
  assert.match(s3, /The release profiles, with their tags and ignored terms, and the custom formats, with their conditions/)
  assert.match(flat(section('Step 1')), /the known-bad release groups, the custom format for releases with no English subtitles,/)
})

test('regressed upgrade: the delete is on the closed list and goes through Sonarr or Radarr into the recycle bin', () => {
  const row = subsection(act(), 'The deletes this skill can do').split('\n').find((l) => l.startsWith('| `regressed-upgrade` |'))
  assert.ok(row, 'no `regressed-upgrade` row in the delete list')
  // Updated for case (d): the "Ruled by" cell points at "The only copy" first.
  assert.match(row, /New file of an import that replaced a file and fails a check that the old file passes, deleted through Sonarr or Radarr into the recycle bin \| "The only copy" \(d\); "Queue fixes": Regressed upgrade \|/)
  // Updated for the shared restore: the delete is step b of "Restore from the recycle bin", with this tag.
  assert.match(regressed(), /Do steps a and b of "Restore from the recycle bin", with the delete tag `regressed-upgrade`/)
  assert.match(flat(subsection(section('Step 5'), 'Restore from the recycle bin')), /b\. Delete the new file through Sonarr or Radarr, with the delete tag of the caller\./)
})

test('regressed upgrade: no question, only when no session plays the item, and the steps come in order', () => {
  const b = regressed()
  assert.match(b, /Fix it with no question when Step 4 finds it and no current session plays the item\. If a session plays it, try again later in the run/)
  // The fix puts back the file the item had, so the Infuse stop (which asks) must not hold it.
  assert.match(b, /The fix puts back the file that the item had, so the resume-point rule and its Infuse stop do not apply/)
  // Updated for the shared restore: steps 2 to 4 run the steps of "Restore from the recycle bin" in order.
  inOrder(b, ['Record the undo data (see "Undo data")',
    'Do steps a and b of "Restore from the recycle bin", with the delete tag `regressed-upgrade`',
    'Do steps c and d of "Restore from the recycle bin"',
    'Do step e of "Restore from the recycle bin", with the `episodeFileDeleted` or `movieFileDeleted` history record of the old file',
    'Mark the release that caused the regression as failed', 'Do the one block action of the reason'], 'regressed upgrade')
})

// Invariant: the identity of a restored file comes from the history record, never
// from its name. A name can belong to the wrong show, which is how the fault began.
test('regressed upgrade: each restored file is identified by the item ID in its history record, and a mismatch goes back out', () => {
  // Updated for the shared restore: step e of "Restore from the recycle bin" holds this rule once for all three rollbacks.
  assert.match(regressed(), /Do step e of "Restore from the recycle bin", with the `episodeFileDeleted` or `movieFileDeleted` history record of the old file/)
  const r = flat(subsection(section('Step 5'), 'Restore from the recycle bin'))
  assert.match(r, /e\. Take the item of each restored file from the item ID of its history record, never from the file name\. If the rescan maps a file to a different item, move it back to the recycle bin, and put the item under "Needs your decision"\./)
})

test('regressed upgrade: the release is blocklisted every time, and the two-failure limit stops a loop', () => {
  const b = regressed()
  assert.match(b, /Mark the release that caused the regression as failed through the Sonarr or Radarr history \(`\/history\/failed`\)\. This blocklists it\. Do this every time/)
  assert.match(b, /"A fix that failed two times" in "Hard limits" stops a loop/)
  hardLimit('A fix that failed two times')
})

test('regressed upgrade: each reason maps to exactly one block action, in a fixed order', () => {
  const b = regressed()
  assert.match(b, /Do the one block action of the reason\. If the new file fails more than one check, use the first reason in this list/)
  inOrder(b, ['**Not the title:**', '**Lost English subtitles:**', '**Lost audio in the original language, or lost English audio:**'], 'block actions')
  assert.match(b, /These block actions are the only config writes of this fix\. "Policy and taste" in "Hard limits" limits them/)
})

test('regressed upgrade: not the title appends a term to the existing guard profile only, and never to a group list', () => {
  const b = regressed()
  // Updated for the guard-profile create: the term goes to the guard profile, existing or new, only after its tests pass.
  assert.match(b, /\*\*Not the title:\*\* add an ignored term to the guard release profile of the item\. A guard release profile is a release profile that is tagged only for that series or movie/)
  // Updated for the two-way test over the whole series: the term must match the bad name and no current file of the series or movie.
  // Updated for round 3: the known-good names leave out the new import and add the import release name of the old file.
  assert.match(b, /Before you save the term, test it against the bad release name: it must match\. Also test it against the known-good names: the release name of each current file of the series or movie other than the new import that is rolled back, plus the release name of the import event of the old file\. None of them can match\./)
  // Updated for the routing rule: a known-good match saves nothing, blocklists only, and is reported, not asked.
  assert.match(b, /If a known-good name matches, save no term\. The blocklist of step 5 is the only action: report it under "Left as is"\./)
  assert.match(b, /If the tests pass, append the term to the existing guard release profile\./)
  assert.match(b, /If the same item regresses again for not the title, put it under "Needs your decision"\./)
  assert.match(b, /Never put the group on a group list: an identity failure never counts toward a group list/)
})

// The custom-format append is the only automatic group-list write. It needs two
// releases (two download IDs) and a parse-API proof, because a saved condition
// can still match nothing.
test('regressed upgrade: lost English subtitles appends the group only after two releases, and the parse API must prove the block', () => {
  const b = regressed()
  assert.match(b, /\*\*Lost English subtitles:\*\* append the release group to the existing release-group condition of the custom format for releases with no English subtitles/)
  // Updated for the threshold: only lost-English-subtitles regressions count toward the two download IDs.
  assert.match(b, /Do this only when that group caused lost-English-subtitles regressions in two different releases \(two download IDs\), in this run or in the kept run folders\. Regressions for other reasons do not count\. If not, the blocklist of step 5 is the only action/)
  // Updated for a missing custom format or condition: no edit, and the item is a proposal for the user.
  // Updated for the routing rule: a missing custom format or condition is a setup gap (class (c)), not a per-item question.
  assert.match(b, /If memory records no custom format for releases with no English subtitles, or that custom format has no release-group condition, the blocklist of step 5 is the only action, and the gap is a setup gap: route it as class \(c\)\./)
  // Updated for the two-way proof: the bad name must match, the restored old file must not, and a failed proof rolls back.
  assert.match(b, /After the edit, send two release names to the Sonarr or Radarr parse API\. The release name that caused the regression must match that custom format\. The release name of the restored old file must not match it\. If either check fails, write back the old condition value from the undo data\. Then the blocklist of step 5 is the only action, and the custom format is a setup gap: route it as class \(c\) one time for that custom format, not for each item\./)
  assert.match(b, /a release matches a custom format only when it matches at least one condition of each condition type\. So a saved edit does not prove that the block works/)
})

test('regressed upgrade: lost audio is blocklist only, and a placeholder group never goes on a group list', () => {
  const b = regressed()
  assert.match(b, /\*\*Lost audio in the original language, or lost English audio:\*\* the blocklist of step 5 is the only action/)
  // Updated for placeholder groups: a lost-English-subtitles regression from such a release gets the blocklist only, not a guard term.
  assert.match(b, /A placeholder group name \(none, unknown, or a "no group" tag\) never goes on a group list\. For a lost-English-subtitles regression from such a release, the blocklist of step 5 is the only action/)
  assert.doesNotMatch(b, /It takes the "Not the title" action/)
})

test('regressed upgrade: "Policy and taste" allows only appends to existing conditions and guard terms, with undo data', () => {
  const p = hardLimit('Policy and taste.')
  assert.match(p, /The one exception is the block actions in "Regressed upgrade" in "Queue fixes"/)
  assert.match(p, /Append only to an existing custom-format condition, or to the ignored terms of an existing guard release profile/)
  // Updated for the guard-profile create: the one create is named, and every other create stays forbidden.
  assert.match(p, /The one create is a guard release profile with ignored terms only, and its new tag, as "Not the title" in "Regressed upgrade" says\. Never create a custom format or any other release profile\. Never change a score, or the profiles that score it/)
  // Updated for the rollback noun: the undo data names what each kind of append writes back.
  assert.match(p, /Record the old value as undo data: the old term list of a release profile, or the old condition value of a custom format\. Record the new value in memory and in the vault runbook/)
})

test('regressed upgrade: "Bad release groups" stays a proposal, except the lost-English-subtitles append', () => {
  const b = queueFix('Bad release groups.')
  assert.match(b, /propose it under "Needs your decision"/)
  assert.match(b, /The one exception to the proposal is the lost-English-subtitles append in "Regressed upgrade", which the skill does by itself/)
})

test('regressed upgrade: undo data, the Step 6 check, and the two pitfalls', () => {
  const u = subsection(section('Step 5'), 'Undo data')
  // Updated for sidecars: the undo row records where each sidecar was in the recycle bin.
  // Updated for the threshold count: the row also keeps the reason, the group, and the download ID, so a later run can count from kept run folders alone.
  // Updated for round 3: the undo data names the `.audit-<run id>` path after the rename in step a, for the file and each sidecar.
  assert.match(u, /\| `regressed-upgrade` restore \| Old path, the `\.audit-<run id>` path after the rename in step a, the `\.audit-<run id>` path of each sidecar after the rename in step a, the ffprobe of both files, the history record, the regression reason, the release group, and the download ID \|/)
  assert.match(u, /\| Block-action append \| The release profile or custom format, and its old value: the old term list of a release profile, or the old condition value of a custom format \|/)
  assert.match(u, /\| Guard profile create \| The ID of the new release profile, and its tag \|/)
  const s6 = flat(section('Step 6'))
  assert.match(s6, /13\. After a "Regressed upgrade" fix, make sure that each restored file is the episode file or movie file of the item that its history record names\. It passes the 25% runtime check, and it has the tracks that the new file did not have\. Its file owner and mode match the other files in its folder/)
  const p = flat(section('Known pitfalls'))
  assert.match(p, /A series guard release profile that matches only `Title \(Year\)` misses release names with the year after the episode number, or with dots \(`Title\.S01E02\.Year\.\.\.`\)\. Test each new term against real release names before you save it/)
  assert.match(p, /In Sonarr and Radarr, a release matches a custom format only when it matches at least one condition of each condition type\. A saved edit to one condition does not prove a block\. Confirm it with the parse API/)
})

// --- Better copy of a movie or episode: the upgrade definition and identity ---
//
// An upgrade must dominate the current file: same or higher quality, no lost
// track, and either higher quality or an added required track. An episode with a
// file can prove its series by a unique title or by a runtime pattern. These
// tests pin those rules and the "Not wanted" split. A pass proves only that the
// text states them. It does not prove the Sonarr lookup or parse behavior.

// Updated for the gate ruling: a lower quality that adds a track is a proven fail ("Not wanted"), and a higher quality needs a current file below the cutoff.
test('better copy: an upgrade dominates the current file, respects the cutoff, and a lower quality that adds a track goes to "Not wanted"', () => {
  const b = betterCopy()
  assert.match(b, /It keeps each required track, and English audio if the current file has it/)
  // Updated for ruling 7 as its owner clarified it: an added track counts at the same or a higher quality.
  assert.match(b, /Its quality is higher and the current file is below the cutoff of the quality profile, or its quality is the same or higher and it adds a required track that the current file does not have, embedded or as a sidecar/)
  assert.match(b, /A file of lower quality that adds a track is not an upgrade: "Not wanted" applies\./)
  assert.doesNotMatch(b, /adds a track is not an upgrade\. It stays held/)
})

// Precedence: the app's own "not an upgrade" or "already imported" reason wins over any other block reason.
test('better copy: a block reason of "not an upgrade" or "already imported" sends the item to "Not wanted", whatever the other reasons are', () => {
  assert.match(betterCopy(), /If the block reasons include "not an upgrade" or "already imported", "Not wanted" applies, whatever the other reasons are/)
})

test('better copy: an episode passes "Import blocked, identity proven", and an identity block reason needs path A or path B', () => {
  const b = betterCopy()
  assert.match(b, /An episode must also pass the other checks of "Import blocked, identity proven"\. For a block reason that questions the identity \("matched by ID", "unexpected considering"\), one of these two paths proves the series instead/)
  assert.match(b, /Path A, a unique title: the Sonarr series lookup on the series title in the parse result of the release name returns exactly one series, and it has the TVDB ID of this series\. Or the episode title or the air date in the file name agrees/)
  assert.match(b, /On both paths, the parse result and the preview agree on one episode for each file, and each file passes the 25% metadata runtime check\./)
  // Updated for the identity ruling: no path means "identity not proven": remove and block, keep the current file, report it as fixed.
  assert.match(b, /If no path passes, the identity is not proven: "Import blocked, identity not proven" applies\. It removes and blocks the download \(`queue-removal`\), and the current file stays\. Report it under "Fixed" as "identity not proven; current file kept"\./)
})

test('better copy: path B needs at least 3 files, a tight runtime match, a wide spread, sound anchors, and no chaining', () => {
  const b = betterCopy()
  inOrder(b, ['Path B, a runtime pattern: all of these are true',
    'The release holds at least 3 files for the series',
    'The runtime of each file is within the tolerance of the file that is now on its episode. The tolerance is 1 min or 2% of that runtime, whichever is larger',
    'The longest and the shortest of those current files differ by more than 3 times the largest tolerance',
    'Each current file passes the 25% metadata runtime check itself',
    'No current file came in through path B, so path B never builds on path B'], 'path B')
  // The no-chaining check needs a record of the path of each earlier import.
  assert.match(b, /The Manual Import record names the path/)
  assert.match(subsection(section('Step 5'), 'Undo data'), /\| Manual Import \| Download ID, item IDs, mode, and for an episode with a file, the identity path \(A or B\) \|/)
})

test('better copy: Step 3 reads the episode file record and the series lookup', () => {
  const s3 = flat(section('Step 3'))
  assert.match(s3, /For each movie or episode with an import-blocked queue item that already has a file: its quality profile/)
  assert.match(s3, /its movie file or episode file record \(quality\)/)
  assert.match(s3, /For each such episode whose block reason questions the identity: the Sonarr series lookup on the series title in the parse result/)
})

// Invariant: blocklist only on a check proven to fail. The Sonarr or Radarr
// "not an upgrade" reason keeps its old no-blocklist removal, and cannot-evaluate
// is held.
test('"Not wanted": the app\'s own reason is removed with no blocklist, a proven fail is removed and blocked, cannot-evaluate is held', () => {
  const n = queueFix('Not wanted.')
  assert.match(n, /If the block reason of Sonarr or Radarr says that the file is not an upgrade, or that the item already has this file, remove the queue row, and the download data that nothing seeds \(`not-wanted`\)\. Do not blocklist it/)
  assert.match(n, /If another blocked download for an item that has a file is proven to fail the upgrade definition in "Better copy of a movie or episode", remove and block it \(`queue-removal`\)/)
  // Updated for the gate ruling: a lower quality that adds a track is no longer held; it is a proven fail like any other.
  assert.match(n, /remove and block it \(`queue-removal`\)\. Blocklist only on a check that is proven to fail\. If a check cannot be evaluated, the item stays held/)
  assert.doesNotMatch(n, /A file of lower quality that adds a track stays held/)
  const row = subsection(section('Step 4'), 'Queue and downloads').split('\n').find((l) => l.startsWith('| Not wanted |'))
  assert.match(row, /Or a blocked download for an item that has a file is proven to fail the upgrade definition in "Better copy of a movie or episode"/)
})

// --- Resume points: a standing answer lifts only the classes its words name ----

test('resume points: a standing answer lifts the Infuse stop only for the classes it names, and a playing session still blocks', () => {
  const a = flat(act())
  assert.match(a, /A standing answer removes this stop for the classes its words name/)
  assert.match(a, /If a standing answer names upgrades, it removes this stop and the resume-point stop for upgrades only\. A current session that plays the file still stops the upgrade/)
  // The old wording let one answer about lost progress lift renames, moves, and remuxes too.
  assert.doesNotMatch(a, /A standing answer that accepts the loss of Infuse progress removes this stop/)
})

// --- Tester additions: cross-references and consistency of the upgrade rules --
//
// A pass proves only that the text is self-consistent: counts, step numbers, and
// the reasons of Step 4 line up with the rules of Step 5. It does not prove any
// Sonarr or Radarr behavior.

// The intro of "Hard limits" names how many delete cases "The only copy" has.
// When a case is added (as (c) was here), a stale count tells the agent that a
// listed case is not an exception.
test('Hard limits: the count of delete cases in the intro matches the lettered cases of "The only copy"', () => {
  const words = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 }
  const m = flat(hardLimits()).match(/the (\w+) delete cases in "The only copy"/)
  assert.ok(m, 'the intro of "Hard limits" does not count the delete cases of "The only copy"')
  const cases = [...hardLimit('The only copy.').matchAll(/\(([a-z])\) `[a-z-]+`:/g)].map((x) => x[1])
  assert.deepEqual(cases, 'abcdef'.slice(0, cases.length).split(''), `cases are not lettered a, b, c...: ${cases.join(',')}`)
  assert.equal(words[m[1]], cases.length, `the intro says "${m[1]}", but "The only copy" has ${cases.length} cases`)
})

// "the blocklist of step 5" is a numeric cross-reference inside the bullet. A
// new step or a reorder would point it at the wrong action with no other test
// noticing.
test('regressed upgrade: the steps are numbered 1..6, and each "step N" reference points at the mark-failed step', () => {
  const raw = rawBullet(queueFixes(), 'Regressed upgrade.')
  const steps = [...raw.matchAll(/^ +(\d+)\. (.*)$/gm)]
  assert.deepEqual(steps.map((s) => Number(s[1])), [1, 2, 3, 4, 5, 6], 'the fix steps are not numbered 1..6')
  const refs = [...flat(raw).matchAll(/\bstep (\d+)\b/g)].map((r) => Number(r[1]))
  assert.ok(refs.length >= 2, `only ${refs.length} "step N" references found; the scan is not seeing the block actions`)
  // Updated for round 3: with no grab record, step 5 says "still do step 6". That is the one reference to step 6.
  assert.equal(refs.filter((n) => n === 6).length, 1, 'step 6 is referenced other than by the no-grab-record sentence')
  assert.match(flat(raw), /skip this step only, and still do step 6\./)
  assert.match(steps[5][2], /^Do the one block action of the reason/)
  for (const n of refs.filter((n) => n !== 6)) {
    assert.ok(steps[n - 1], `"step ${n}" names no step of the fix`)
    assert.match(steps[n - 1][2], /^Mark the release that caused the regression as failed/, `"step ${n}" is not the mark-failed step`)
  }
})

// Invariant: every check that Step 4 can fail a regressed upgrade on has exactly
// one block action in Step 5. A check with no action leaves the agent with no
// rule; an action with no check is dead text.
test('regressed upgrade: each check of the Step 4 row has one block action in Step 5, and each action has a check', () => {
  const row = subsection(section('Step 4'), 'Queue and downloads').split('\n').find((l) => l.startsWith('| Regressed upgrade |'))
  assert.ok(row, 'no Regressed upgrade row in "Queue and downloads"')
  const labels = [...rawBullet(queueFixes(), 'Regressed upgrade.').matchAll(/^ +- \*\*([^*]+):\*\*/gm)].map((m) => m[1].toLowerCase())
  assert.equal(labels.length, 3, `block-action labels: ${labels.join(' | ')}`)
  const checks = ['not the title', 'lost audio in the original language', 'lost english subtitles', 'lost english audio']
  for (const c of checks) {
    assert.ok(row.toLowerCase().includes(c), `the Step 4 row does not name the check "${c}"`)
    assert.equal(labels.filter((l) => l.includes(c)).length, 1, `the check "${c}" maps to ${labels.filter((l) => l.includes(c)).length} block actions`)
  }
  for (const l of labels) assert.ok(checks.some((c) => l.includes(c)), `the block action "${l}" has no check in Step 4`)
})

// Markdown nests a list item by its indent. Under "6. " the children sit at 3
// spaces, under "22. " at 4. A child at a width between the two renders by luck,
// and the next edit that trusts it nests a bullet under the wrong parent.
// Defect proof: f45668b re-indented one child of item 6 from 3 to 4 spaces.
test('Step 3: each nested bullet is indented to the content of its numbered item', () => {
  const bad = []
  let width = null
  for (const line of section('Step 3').split('\n')) {
    const num = line.match(/^(\d+\. )/)
    if (num) { width = num[1].length; continue }
    const sub = line.match(/^( +)- /)
    if (!sub || width === null) continue
    const n = sub[1].length
    if (n !== width && n < width + 2) bad.push(`${n} spaces, want ${width}: ${line.trim().slice(0, 70)}`)
  }
  assert.deepEqual(bad, [], 'these Step 3 bullets do not line up with their numbered item')
})

// "The target state" says English audio "never replaces a file that has the
// required audio and subtitles". "Regressed upgrade" restores the old file when
// the new file lost English audio, even when the new file has every required
// track. The owner ruled that the restore is the one exception, so the target
// state must name it while the restore keeps the lost-English-audio check.
// Updated for the gate ruling: was a todo contract; the target state now names the exception.
test('the target state names the "Regressed upgrade" restore as the one exception to "English audio never replaces a file"', () => {
  const t = flat(section('The target state'))
  assert.match(t, /It never replaces a file that has the required audio and subtitles, and the skill never gives up a required track to get it\. The one exception: a "Regressed upgrade" fix puts back an old file that had English audio\./)
  assert.match(queueFix('Regressed upgrade.'), /lost English audio/)
})

// "The only copy" says "Delete a library video only in one of these cases". The
// `regressed-upgrade` delete (new file of a regressed import) and the
// `failed-replacement` delete delete a library video with no question, so each
// must be a case there, and its row in the delete list must point at that case.
// Updated for the gate ruling: was a todo contract; the two deletes are cases (d) and (e) now.
test('every no-question delete of a library video is a case of "The only copy", and its delete-list row points at that case', () => {
  const only = hardLimit('The only copy.')
  assert.match(only, /Delete a library video only in one of these cases/)
  assert.match(only, /\(d\) `regressed-upgrade`: the new file of a Regressed upgrade in "Queue fixes", deleted into the recycle bin while the old file comes back\./)
  assert.match(only, /\(e\) `failed-replacement`: a replacement that failed Step 6, deleted into the recycle bin while the old file comes back\./)
  const rows = subsection(act(), 'The deletes this skill can do').split('\n')
  for (const [t, c] of [['regressed-upgrade', 'd'], ['failed-replacement', 'e']]) {
    const row = rows.find((l) => l.startsWith(`| \`${t}\` |`))
    assert.ok(row, `no \`${t}\` row in the delete list`)
    assert.ok(row.split('|')[3].includes(`"The only copy" (${c})`), `the \`${t}\` row does not point at "The only copy" (${c})`)
  }
})

// Fail closed: an Upgrade delete whose old file cannot be checked is reported as
// "cannot evaluate", and no fix runs on a guess.
test('regressed upgrade: with no readable old file in the recycle bin, the import is "cannot evaluate" under "Left as is", and no fix runs', () => {
  const row = subsection(section('Step 4'), 'Queue and downloads').split('\n').find((l) => l.startsWith('| Regressed upgrade |'))
  assert.ok(row, 'no Regressed upgrade row in "Queue and downloads"')
  assert.match(row, /If the history shows an Upgrade delete but the old file is not in the recycle bin, no recycle bin is set, or the old file cannot be read, report the import as "cannot evaluate" under "Left as is", with the history record\. No fix runs\./)
})

// --- Tester additions, gate round 2: the reworked upgrade rules ----------------
//
// A pass proves only what the text states. It does not prove any Sonarr or
// Radarr behavior (recycle-bin naming, `/history/failed` side effects).

// Defect proof. "Better copy" lists "The resume-point rule passes" as one of the
// checks of the upgrade definition, and "Not wanted" removes and blocks a
// download that is "proven to fail the upgrade definition". A resume point, a
// playing session, or the Infuse-over-SMB stop is the state of the viewer, not
// of the release. As written, a user who is mid-episode gets a correct upgrade
// blocklisted for good. Invariant: a viewer-state check never blocklists a
// release. The maker can fix it either way: take the check out of the
// definition (hold the import instead), or say in the rule that a failure of it
// holds the item and never blocklists.
test('better copy: a resume point or a playing session never blocklists the release', () => {
  const raw = rawBullet(queueFixes(), 'Better copy of a movie or episode.')
  const def = raw.split(/It is an upgrade when all of these are true:/)[1]?.split(/\n\s*\n/)[0] ?? ''
  assert.ok(def.trim(), 'no upgrade definition list in "Better copy of a movie or episode"')
  const viewerCheckInDefinition = /resume[- ]point|session plays|Infuse/i.test(def)
  // A chunk is one list item or one paragraph, so the exemption may sit in the
  // sentence after the check that it exempts.
  const chunks = [...raw.split(/\n(?=\s*- )|\n\s*\n/), queueFix('Not wanted.')].map(flat)
  const exempt = chunks.some((s) => /resume[- ]point|session plays/i.test(s) &&
    /\bheld\b|stays held|Needs your decision|never blocklist|not blocklist|no blocklist|`blocklist=false`|later in the run/i.test(s))
  assert.ok(!viewerCheckInDefinition || exempt,
    'the resume-point check is part of the upgrade definition, and a proven fail of that definition is removed and blocked ' +
    '("Not wanted"), so a resume point blocklists a good release; no sentence holds the item instead')
})

// Invariant: a rollback can only write back what the undo data recorded. The
// custom-format rollback writes back "the old condition", but the undo row and
// "Policy and taste" record "its old term list". A Sonarr or Radarr release-group
// condition holds one regex, not a term list, so an agent that follows the undo
// row records the wrong thing. The test takes the noun from the rollback
// sentence, so either text can change to match the other.
test('regressed upgrade: what the custom-format rollback writes back is what the undo data records', () => {
  const rollback = regressed().match(/write back the old ([a-z -]+?) from the undo data/)
  assert.ok(rollback, 'the custom-format rollback no longer writes back from the undo data')
  const noun = rollback[1]
  const row = subsection(section('Step 5'), 'Undo data').split('\n').find((l) => l.startsWith('| Block-action append |'))
  assert.ok(row, 'no "Block-action append" row in "Undo data"')
  assert.ok(row.includes(`old ${noun}`), `the rollback writes back "the old ${noun}", but the undo row records: ${row}`)
  assert.ok(flat(hardLimit('Policy and taste.')).includes(`old ${noun}`), `"Policy and taste" does not record "the old ${noun}" as undo data`)
})

// Every quoted name in the "Regressed upgrade" fix and its Step 4 row must lead
// somewhere: a heading, a bold rule title, or one of the literal values the
// skill quotes on purpose. A renamed rule otherwise leaves a dead pointer.
test('regressed upgrade: each quoted name in the fix and its Step 4 row resolves to a heading or a bold rule title', () => {
  const anchors = new Set([
    ...[...skill.matchAll(/^#{2,3} (.+)$/gm)].map((m) => m[1].trim()),
    ...[...skill.matchAll(/^\s*- \*\*([^*]+)\*\*/gm)].map((m) => m[1].trim().replace(/[.:]$/, '')),
  ])
  const literals = new Set(['no group', 'cannot evaluate'])
  const row = subsection(section('Step 4'), 'Queue and downloads').split('\n').find((l) => l.startsWith('| Regressed upgrade |'))
  assert.ok(row, 'no Regressed upgrade row in "Queue and downloads"')
  const refs = [...`${regressed()} ${row}`.matchAll(/"([^"]+)"/g)].map((m) => m[1])
  assert.ok(refs.length >= 5, `only ${refs.length} quoted names found`)
  const dangling = [...new Set(refs)].filter((r) => !anchors.has(r) && !literals.has(r))
  assert.deepEqual(dangling, [], 'these quoted names resolve to no heading, bold rule, or known literal')
})

// Regression pin for ruling 7 plus f3dd7b4: the cutoff gate applies only to a
// higher quality. A same-quality copy that adds a required track still counts
// at or above the cutoff, and the cutoff never lets a lower quality in.
test('better copy: the cutoff gates only a higher quality; a same-quality copy that adds a track is not cut off', () => {
  const b = betterCopy()
  const clause = b.match(/Its quality is higher and the current file is below the cutoff of the quality profile, or (.*?)\./)
  assert.ok(clause, 'the higher-quality clause no longer names the cutoff')
  // Updated for ruling 7 as its owner clarified it: the track branch reads "the same or higher", and the cutoff still gates only the quality branch.
  assert.match(clause[1], /^its quality is the same or higher and it adds a required track/)
  assert.doesNotMatch(clause[1], /cutoff/, 'the cutoff now gates the same-quality branch too')
  assert.match(b, /Its quality is the same as or higher than the quality of the current file, in the order of the quality profile of the item/)
})

// Tester (gate round 2) contract, made real for the shared restore. Step b of the
// restore deletes the new file into the recycle bin. When the naming format
// leaves the quality out of the file name, the new and the old file have the
// same name there. Step a renames the old file and its sidecars inside the
// recycle bin first, so the delete cannot overwrite the only good copy.
// Updated for the gate ruling: was a todo contract; the restore renames before any delete.
test('restore: the old file and its sidecars get a unique name in the recycle bin before any delete', () => {
  const r = flat(subsection(section('Step 5'), 'Restore from the recycle bin'))
  inOrder(r, [
    'a. Before any delete, rename the old file and each of its subtitle sidecars inside the recycle bin. Give each one a unique name with the suffix `.audit-<run id>`, and record those paths in the undo data.',
    'b. Delete the new file through Sonarr or Radarr, with the delete tag of the caller.',
    'c. Move the old file and each of its sidecars back to their old paths, without the suffix.',
    'd. Rescan.',
    'e. Take the item of each restored file from the item ID of its history record, never from the file name.'], 'the restore procedure')
  assert.match(r, /The caller names the delete tag: `failed-replacement` or `regressed-upgrade`/)
})

// One procedure, three callers: a rollback that restates its own steps drifts.
test('restore: the three rollbacks all run "Restore from the recycle bin", and none restates its steps', () => {
  assert.match(betterCopy(), /If the new file fails Step 6, run "Restore from the recycle bin" with the delete tag `failed-replacement`\./)
  assert.match(libraryFix('No audio in the original language.'), /If the replacement fails Step 6, run "Restore from the recycle bin" with the delete tag `failed-replacement`\./)
  assert.match(regressed(), /Do steps a and b of "Restore from the recycle bin", with the delete tag `regressed-upgrade`/)
  for (const [name, b] of [['Better copy', betterCopy()], ['No audio', libraryFix('No audio in the original language.')], ['Regressed upgrade', regressed()]]) {
    assert.doesNotMatch(b, /move the old file back from the recycle bin/i, `${name} restates the restore`)
  }
  const u = subsection(section('Step 5'), 'Undo data')
  // Updated for round 3: after a rollback, the undo data names the `.audit-<run id>` path after the rename in step a, for the file and each sidecar.
  assert.match(u, /\| Replacement \| Recycle-bin path \(after a rollback, the `\.audit-<run id>` path after the rename in step a\), the paths of both files, and the recycle-bin path of each sidecar \(after a rollback, its `\.audit-<run id>` path after the rename in step a\) \|/)
  const s3 = flat(section('Step 3'))
  assert.doesNotMatch(s3, /any English subtitle sidecar next to it/)
  assert.equal((s3.match(/plus every subtitle sidecar next to it/g) ?? []).length, 2, 'Step 3 items 6 and 22 do not both read every sidecar')
})

// Tester (gate round 2) contract, made real. `/history/failed` starts the app's
// own search when `autoRedownloadFailed` is on. The skill counts that search as
// its one search, and starts no search when the setting is off.
// Updated for the gate ruling: was a todo contract; the step names the search and counts it.
test('regressed upgrade: the search that marking the release failed starts is counted as the one search', () => {
  const b = regressed()
  assert.match(b, /When `autoRedownloadFailed` is on \(Step 3 item 18\), marking the release failed starts the app's own search\. Count it as the one search for the item in this run, and start no other\. When it is off, start no search\. The restored file is the item's file\./)
  assert.ok(section('Step 3').includes('`autoRedownloadFailed`'), 'Step 3 does not read `autoRedownloadFailed`')
})

// Tester (gate round 2) contract, made real. A download that maps to an episode
// with a file gets one outcome: a Better-copy path can prove it; if none does,
// "identity not proven" removes and blocks it, and the current file stays.
// Updated for the gate ruling: was a todo contract; "identity not proven" wins.
test('identity: a download for an episode with a file is proven by a Better-copy path, or removed and blocked with the current file kept', () => {
  const n = queueFix('Import blocked, identity not proven.')
  assert.match(n, /A file that maps to an episode that already has a file counts as not proven, unless a path in "Better copy of a movie or episode" proves it, or the block reason is "not an upgrade" or "already imported"\./)
  assert.match(n, /Otherwise, remove and block the item \(`queue-removal`\)/)
  assert.match(n, /If Step 4 counted more than 3 identity failures for a series, make no removals for that series, and put it under "Needs your decision"/)
  assert.match(betterCopy(), /If no path passes, the identity is not proven: "Import blocked, identity not proven" applies\./)
  assert.doesNotMatch(betterCopy(), /If no path passes, put the item under "Needs your decision"/)
})

// --- Round 2: the routing rule and fail-closed checks --------------------------
//
// The owner's direction: the skill decides and fixes on its own, and asks only
// about new situations. These tests pin the four routing classes, the fail-closed
// rule of the queue fixes, and each reroute in the rules that this PR changes. A
// pass proves only that the text states them.

test('routing rule: four classes, with the deferral escalation after 3 kept run folders and the one-time setup-gap report', () => {
  const a = flat(act())
  assert.match(a, /\*\*The routing rule\.\*\* It applies to the queue and library items of the rules that name a class below, never to a stack-safety check\. Each other item goes under "Needs your decision"\./)
  assert.match(a, /\*\*\(a\) Temporary input:\*\* an API read failed, a provider is at its limit, a session plays the item, a pack is still partial, or a file changed in the last 5 min\. Write nothing\. Record the item as deferred in the run folder, with its item ID and a reason code\. These are the only reason codes: `api-read-failed`, `bazarr-limit`, `bazarr-pending`, `session-playing`, `pack-partial`, `file-changing`, `resume-point`, `cannot-probe`\. Every class \(a\) deferral names one of them\. The next run tries it again\. If the same item is deferred for the same reason code in 3 kept run folders, put it under "Needs your decision"\./)
  assert.match(a, /\*\*\(b\) Structurally absent input:\*\* take the action that the rule of the class names for that absence\. Report it under "Fixed" if the action wrote something, and under "Left as is" if not\./)
  assert.match(a, /\*\*\(c\) Setup gap:\*\* for example, no recycle bin is set, memory records no custom format for releases with no English subtitles, that custom format has no release-group condition, or a custom format fails the parse check after an edit\. The first time, put it under "Needs your decision" with the recommended setup, and record "reported <date>" in memory\. After that, give only a one-line "Left as is"\./)
  assert.match(a, /\*\*\(d\) Everything else:\*\* hard limits, account failures, stack-safety rows, the recurrence escalations, and situations that no rule covers stay under "Needs your decision"\./)
})

test('fail closed: a queue-fix check uses only values that Step 3 read, and an unread value or an empty set of names writes nothing', () => {
  const q = flat(queueFixes().split(/^- /m)[0])
  assert.match(q, /A check in a queue fix uses only values that Step 3 read\. A value that Step 3 did not read, or could not read, makes the check cannot evaluate\. So does a set of names that the check needs but that is empty\./)
  assert.match(q, /A check that cannot be evaluated runs no write of its fix: no import, no delete, no blocklist, no config append\./)
  // Updated for round 3: the routing sentence is limited to rules that name a class, and each class (a) input names its code.
  assert.match(q, /In a rule of this section that names a class of the routing rule, route the item by the routing rule in "When to act and when to ask", and name the missing input: a failed read is class \(a\) with `api-read-failed`, a probe of a file that changed in the last 5 min is class \(a\) with `file-changing`, and a value that does not exist is class \(b\)\./)
  assert.match(q, /In any other rule, a check that cannot be evaluated writes nothing, and the item keeps the outcome that rule names when its fix does not apply\./)
})

// The narrower result of one rule: an empty set of known-good names saves no
// guard term, but the blocklist of the regression still runs.
test('fail closed: an empty or unread set of release names saves no append, and the blocklist of step 5 still runs', () => {
  const b = regressed()
  assert.match(b, /If that set of names is empty or was not read, the test cannot be evaluated: save no term, and the blocklist of step 5 is the only action\./)
  assert.match(b, /If Step 3 did not read the release name that caused the regression or the release name of the old file, the check below cannot be evaluated: save no append, and the blocklist of step 5 is the only action\./)
  const s3 = flat(section('Step 3'))
  // Updated for round 3: Step 3 reads the known-good names, which leave out the new import.
  assert.match(s3, /For each such import: the known-good release names, from the import or grab history\. They are the release name of each current file of that series or movie other than the new import, plus the release name of the import event of the old file\. Also the release group, the download ID, and the grab event of the new import\./)
  assert.match(s3, /The tags, and the tag details \(`tag\/detail`\) that list each item that uses each tag\./)
})

test('regressed upgrade: a session at the end of the run defers the item, and an unmonitored item goes to the user', () => {
  const b = regressed()
  assert.match(b, /If a session still plays the item at the end of the run, defer it under class \(a\) of the routing rule, with the reason code `session-playing`\./)
  assert.match(b, /Then read the item again\. If the delete unmonitored it, put it under "Needs your decision", and leave it unmonitored\./)
  assert.match(flat(section('Step 6')), /13\. After a "Regressed upgrade" fix,[^]*The item is still monitored, or it is under "Needs your decision"\./)
})

// A lost English subtitle that Bazarr can find is no regression: the restore
// must not undo a better file for a gap that a search closes.
test('regressed upgrade: lost English subtitles alone becomes a regression only after a Bazarr search finds none', () => {
  const b = regressed()
  // Updated for round 3: the provider limit is read before the search starts, and an unfinished search is a `bazarr-pending` deferral.
  assert.match(b, /If lost English subtitles is the only failed check, it is not yet a regression\. First read the Bazarr provider state \(Step 3 item 10\)\. If Bazarr shows a provider at its limit, the check cannot be evaluated: defer the item under class \(a\), with the reason code `bazarr-limit`\. If not, start the Bazarr search for the new file, as in "Missing English subtitles" in "Library fixes"\./)
  inOrder(b, ['First read the Bazarr provider state', 'with the reason code `bazarr-limit`', 'If not, start the Bazarr search'], 'lost English subtitles')
  assert.match(b, /If the search finds an English subtitle, it is not a regression\. If the search has not finished at the end of the run, defer the item under class \(a\) with `bazarr-pending`\. Only a search that ends with no English subtitle makes it a lost-English-subtitles regression\./)
  libraryFix('Missing English subtitles.')
})

test('regressed upgrade: with no grab record in the history, the restore stays, and the release is reported as not blocklisted', () => {
  // Updated for round 3: only step 5 is skipped; the block action of step 6 still runs.
  assert.match(regressed(), /If the history no longer holds the grab record of the release, `\/history\/failed` cannot run\. Then keep the restore, skip this step only, and still do step 6\. Report the item under "Fixed" with the note `release not blocklisted: no history record`\. If the same item regresses again, "A fix that failed two times" applies\./)
})

// The one create that "Policy and taste" allows: a guard profile on a tag that no
// other item uses, so the ignored term can block only this series or movie.
test('regressed upgrade: with no guard profile, the skill creates one on a new, unused tag, and an in-use tag is a setup gap', () => {
  const b = regressed()
  // Updated for round 3: the tag comes first and is proven unused; the profile is created with it, then read back.
  assert.match(b, /If the item has no guard release profile, create one in this order\. \(1\) Create the tag `<series-or-movie-slug>-guard`\. \(2\) Prove from the tag details of Step 3 item 22 that no item uses it: no release profile, delay profile, indexer, download client, notification, or other item\. If the tag is in use, route it as class \(c\), and save nothing\./)
  assert.match(b, /Add the tag to this item only\. Record the profile ID and the tag as undo data\./)
  // The create runs only after the same tests as an append.
  inOrder(b, ['Before you save the term, test it', 'If the tests pass, append the term', 'create one in this order'], 'not the title')
})

test('better copy: no recycle bin is a setup gap, and an unreadable codec is a `cannot-probe` deferral', () => {
  const b = betterCopy()
  assert.match(b, /An upgrade imports only when Sonarr or Radarr has a recycle bin set\. With none, route the item as class \(c\) of the routing rule\./)
  assert.match(b, /A codec that the bundled ffprobe cannot read is a deferral with the reason code `cannot-probe`\./)
  assert.doesNotMatch(subsection(section('Step 5'), 'Undo data'), /With no recycle bin, label it a \*\*record\*\*/)
})

test('regressed upgrade: the Step 4 cannot-evaluate case routes a missing recycle bin as a setup gap and a failed read as a deferral', () => {
  const row = subsection(section('Step 4'), 'Queue and downloads').split('\n').find((l) => l.startsWith('| Regressed upgrade |'))
  // Updated for round 3: the failed-read deferral names `api-read-failed`.
  assert.match(row, /With no recycle bin set, also route the setup gap as class \(c\) of the routing rule\. If a read of the old file failed, defer the import under class \(a\) with `api-read-failed` instead\./)
})

// Negative pin. Updated for round 3: it scans the whole of each changed rule,
// not one sentence pattern. Each sentence that names "Needs your decision" must
// be on the allowlist below. A new route to the user, such as an appended "Then
// put the item under ..." sentence, fails here until a review adds it.
test('routing: in the changed rules, "Needs your decision" appears only in the allowed sentences', () => {
  const row = subsection(section('Step 4'), 'Queue and downloads').split('\n').find((l) => l.startsWith('| Regressed upgrade |'))
  const texts = {
    'Queue fixes preamble': flat(queueFixes().split(/^- /m)[0]),
    'Import blocked, identity not proven': queueFix('Import blocked, identity not proven.'),
    'Better copy': betterCopy(),
    'Regressed upgrade': regressed(),
    'Not wanted': queueFix('Not wanted.'),
    'Restore from the recycle bin': flat(subsection(section('Step 5'), 'Restore from the recycle bin')),
    'Step 4 row': flat(row),
    'class (a)': flat(act()).match(/\*\*\(a\) Temporary input:\*\*.*?(?=\*\*\(b\))/)?.[0] ?? '',
  }
  const ALLOWED = {
    'identity failures over 3 per series': 'If Step 4 counted more than 3 identity failures for a series, make no removals for that series, and put it under "Needs your decision".',
    'the manual-matching series': 'For a series that memory marks for manual matching, put the unmatched items under "Needs your decision", with no blocklist.',
    'unmonitored after restore': 'If the delete unmonitored it, put it under "Needs your decision", and leave it unmonitored.',
    'a restored file mapped to a different item': 'If the rescan maps a file to a different item, move it back to the recycle bin, and put the item under "Needs your decision".',
    'a repeated not-the-title regression': 'If the same item regresses again for not the title, put it under "Needs your decision".',
    'a repeat with no grab record': 'If a kept run folder already records a regressed-upgrade fix for the same item with no blocklist written, put the item under "Needs your decision".',
    'a purged old file of a deferred item': 'If a kept run folder records the import as a class (a) deferral and the old file is no longer in the recycle bin, put it under "Needs your decision", and name the recycle-bin cleanup setting.',
    'the Infuse class (d) route': 'If the Infuse-over-SMB stop applies and no standing answer names upgrades, route the item as class (d).',
    'the class (a) 3-run escalation': 'If the same item is deferred for the same reason code in 3 kept run folders, put it under "Needs your decision".',
  }
  for (const [name, t] of Object.entries(texts)) assert.ok(t.length > 50, `no text for ${name}`)
  const all = Object.values(texts).join(' ')
  for (const [name, s] of Object.entries(ALLOWED)) assert.ok(all.includes(s), `the allowed sentence for ${name} is gone or changed`)
  const allowed = new Set(Object.values(ALLOWED))
  const bad = []
  for (const [name, t] of Object.entries(texts)) {
    for (const s of t.split(/(?<=\.)\s+/)) if (/Needs your decision/.test(s) && !allowed.has(s.trim())) bad.push(`${name}: ${s}`)
  }
  assert.deepEqual(bad, [], 'these sentences send an item to "Needs your decision" and are not on the allowlist')
})

// --- Round 3 tester pins: routing-rule wiring and the shared restore ---------
//
// The rework routes items by class and makes three rollbacks share one restore.
// These pins guard the wiring between the parts: a class reference that names
// no class, a routing reference that leaks into the stack-safety text, a reason
// code that drifts (the 3-folder escalation matches on it), or a restore caller
// with no recycle-bin gate. A pass proves only that the text states them.

const ROUTING_CLASSES = ['a', 'b', 'c', 'd']

test('routing: the routing rule defines exactly classes (a) to (d), and every class reference names one of them', () => {
  const rule = flat(act()).match(/\*\*The routing rule\.\*\*.*?(?=### |$)/)?.[0] ?? ''
  assert.ok(rule.length > 50, 'no routing rule text')
  const defined = [...rule.matchAll(/\*\*\(([a-z])\) [^*]+:\*\*/g)].map((m) => m[1])
  assert.deepEqual(defined, ROUTING_CLASSES, 'the routing rule does not define exactly (a), (b), (c), (d) in order')
  const refs = [...skill.matchAll(/\bclass \(([a-z])\)/g)].map((m) => m[1])
  assert.ok(refs.length >= 10, `only ${refs.length} class references; the routing wiring is gone`)
  for (const r of refs) assert.ok(ROUTING_CLASSES.includes(r), `"class (${r})" names no class of the routing rule`)
})

// "never to a stack-safety check": the routing rule may not soften a stack
// fault (VPN leak, tunnel, seeding, usenet-first) into a deferral or a one-line
// "Left as is". Stack text that names a routing class breaks that boundary.
test('routing: no stack-safety text names the routing rule or a routing class', () => {
  const texts = {
    'Stack health': subsection(section('Step 4'), 'Stack health'),
    'Classify a service failure': subsection(section('Step 4'), 'Classify a service failure'),
    'Stack fixes': stackFixes(),
    'The client-fault rule': clientFaultRule(),
  }
  for (const [name, t] of Object.entries(texts)) {
    assert.ok(t.length > 100, `no text for ${name}`)
    assert.doesNotMatch(t, /routing rule|\bclass \([a-d]\)/, `${name} routes a stack-safety item by class`)
  }
  assert.match(flat(act()), /never to a stack-safety check/)
})

// The class (a) escalation matches deferrals across run folders by item ID and
// reason code. A code that is spelled two ways, or used for two reasons, makes
// the count wrong: the item never escalates, or escalates early.
// Updated for round 3: the routing rule lists the only codes. Every code that a
// deferral uses is on that list, and every listed code is used.
const REASON_CODES = ['api-read-failed', 'bazarr-limit', 'bazarr-pending', 'session-playing', 'pack-partial', 'file-changing', 'resume-point', 'cannot-probe']
test('routing: every reason code that a deferral uses is on the closed list, and every listed code is used', () => {
  const a = flat(act()).match(/\*\*\(a\) Temporary input:\*\*.*?(?=\*\*\(b\))/)?.[0] ?? ''
  const list = a.match(/These are the only reason codes: ([^.]*)\./)?.[1] ?? ''
  assert.deepEqual((list.match(/`[^`]+`/g) ?? []).map((c) => c.slice(1, -1)), REASON_CODES, 'the closed list of reason codes changed')
  assert.match(a, /Every class \(a\) deferral names one of them\./)
  const used = new Set()
  for (const s of flat(skill).split(/(?<=\.)\s+/)) {
    if (s.startsWith('These are the only reason codes:') || !/class \(a\)|\bdefer|reason code/.test(s)) continue
    for (const m of s.matchAll(/`([a-z]+(?:-[a-z]+)+)`/g)) used.add(m[1])
    // Each sentence that defers an item names its code.
    if (/\bdefers? (it|the (item|import|pack))\b|\bis deferred under class \(a\)/.test(s)) {
      assert.ok(REASON_CODES.some((c) => s.includes(`\`${c}\``)), `a deferral names no reason code: ${s}`)
    }
  }
  for (const c of used) assert.ok(REASON_CODES.includes(c), `reason code ${c} is not on the closed list`)
  for (const c of REASON_CODES) assert.ok(used.has(c), `listed reason code ${c} is used by no deferral`)
  // The escalation itself keys on the item and the code.
  assert.match(flat(act()), /Record the item as deferred in the run folder, with its item ID and a reason code\./)
})

// The restore deletes the new file on the premise that the old file is safe in
// the recycle bin. Every caller must therefore run only when a recycle bin is
// set; a caller with no such gate would delete the only copy.
test('restore: exactly three callers run "Restore from the recycle bin", and each is gated on a recycle bin', () => {
  const callers = { 'Better copy': betterCopy(), 'No audio': libraryFix('No audio in the original language.'), 'Regressed upgrade': regressed() }
  const outside = flat(skill.replace(subsection(section('Step 5'), 'Restore from the recycle bin'), ''))
  const total = (outside.match(/"Restore from the recycle bin"/g) ?? []).length
  const inCallers = Object.values(callers).reduce((n, t) => n + (t.match(/"Restore from the recycle bin"/g) ?? []).length, 0)
  assert.equal(total, inCallers, 'a rule outside the three named callers runs the restore')
  for (const [name, t] of Object.entries(callers)) assert.match(t, /"Restore from the recycle bin"/, `${name} no longer runs the restore`)
  assert.match(callers['Better copy'], /An upgrade imports only when Sonarr or Radarr has a recycle bin set\./)
  assert.match(callers['No audio'], /A `recycleBin` is set in Sonarr or Radarr\./)
  const row = subsection(section('Step 4'), 'Queue and downloads').split('\n').find((l) => l.startsWith('| Regressed upgrade |'))
  assert.match(row, /no recycle bin is set, or the old file cannot be read, report the import as "cannot evaluate"[^|]*No fix runs\./)
  // The procedure names only the tags of these callers, and each tag is on the closed delete list.
  const r = flat(subsection(section('Step 5'), 'Restore from the recycle bin'))
  assert.match(r, /The caller names the delete tag: `failed-replacement` or `regressed-upgrade`\./)
  const tags = subsection(act(), 'The deletes this skill can do').split('\n').map((l) => l.match(/^\| (`[^`]+`) \|/)?.[1]).filter(Boolean)
  for (const tag of ['`failed-replacement`', '`regressed-upgrade`']) assert.ok(tags.includes(tag), `${tag} is not on the closed delete list`)
})

// Contract, closed in round 3. In Sonarr and Radarr a release profile with no
// tag applies to every series or movie. If the create succeeds and the tag step
// fails or runs later, the ignored term blocks releases library-wide. So the tag
// is created and proven unused first, the profile is created with that tag in
// the same call, and a profile read back with no tag is deleted at once.
test('regressed upgrade: a created guard release profile is never saved without its tag', () => {
  const b = regressed()
  inOrder(b, [
    '(1) Create the tag `<series-or-movie-slug>-guard`.',
    '(2) Prove from the tag details of Step 3 item 22 that no item uses it',
    'If the tag is in use, route it as class (c), and save nothing.',
    '(3) Create the release profile with this ignored term only and with that tag, in the same create call.',
    '(4) Read the profile back. If it has no tag, delete it at once, and route it as class (c).',
  ], 'the guard-profile create')
  assert.match(b, /Never save a release profile with no tag: an untagged release profile applies to every series or movie\./)
  assert.doesNotMatch(b, /create one release profile with this ignored term only\. Tag it/)
  // The read-back delete is a config undo of this fix, not a delete of user data, so the closed delete list names it as an exception.
  assert.match(flat(subsection(act(), 'The deletes this skill can do')), /The guard release profile of "Regressed upgrade" is not on it either: the run deletes only a profile that it created in the same fix and that has no tag when read back, and that profile is no user data\./)
})

// Contract, closed in round 3. The Step 7 bullet names what the routing rule
// sends to the user, so Step 7 and the routing rule give one outcome per item.
test('report: the Step 7 "Needs your decision" list agrees with the routing rule', () => {
  const s7 = flat(section('Step 7'))
  const need = s7.match(/\*\*Needs your decision:\*\*[^*]*/)?.[0] ?? ''
  assert.ok(need.length > 20, 'no "Needs your decision" bullet in Step 7')
  assert.match(need, /the items that the routing rule sends there: class \(c\) the first time, class \(d\), and class \(a\) after its 3-run escalation\./)
  assert.doesNotMatch(need, /fail a condition of the act rule/)
})

// Contract, closed in round 3. Infuse over SMB is a setup fact, not a temporary
// input, so a deferral under it never clears by itself. An upgrade under the
// Infuse stop is class (d), like the act rule says; only a resume point or a
// session that can end is a class (a) deferral.
test('better copy: an upgrade under the Infuse-over-SMB stop has one outcome, not a question and a deferral', () => {
  assert.match(flat(act()), /If Infuse reads the library over SMB, put each rename, move, remux, and upgrade under "Needs your decision"/)
  const b = betterCopy()
  assert.match(b, /If the Infuse-over-SMB stop applies and no standing answer names upgrades, route the item as class \(d\)\. If a Jellyfin resume point or a playing session blocks it, defer it under class \(a\) with `resume-point`\. A failed read defers it with `api-read-failed`\./)
  assert.doesNotMatch(b, /the resume-point rule must pass[^.]*\. If it does not, the item stays held: defer it under class \(a\)/)
})

// Contract, closed in round 3. A class (a) deferral is visible in each report
// as a count by reason code, and memory keeps each deferred item ID with its
// code, so the 3-folder escalation can match it.
test('report: deferred items are visible in the report and carry a fixed reason code for each class (a) cause', () => {
  const s7 = flat(section('Step 7'))
  const lists = s7.match(/Then give (\w+) short lists:.*?(?=For each renamed)/)?.[0] ?? ''
  inOrder(lists, ['**Left as is:** each low-impact fault, and the reason.', '- One line: `Deferred: <count>, by reason code`.'], 'the Step 7 lists')
  assert.match(s7, /Record in memory and in the vault runbook: the date of this audit \(it sets the next default scope\), the deferred files, and each class \(a\) item ID with its reason code,/)
  const a = flat(act()).match(/\*\*\(a\) Temporary input:\*\*.*?(?=\*\*\(b\))/)?.[0] ?? ''
  assert.equal((a.match(/`[a-z-]+`/g) ?? []).length, REASON_CODES.length, 'class (a) does not list one fixed code for each cause')
})

// Contract, closed in round 3. The default scope is the files changed since the
// last audit, so a deferred item falls out of the next run's scope unless Step
// 2 adds it. Step 2 adds every class (a) item of the last kept run folder.
test('scope: an item deferred under class (a) is in the scope of the next default run', () => {
  assert.match(flat(section('Step 2')), /4\. Add the deferred files from the last audit, and every item that the last kept run folder records as a class \(a\) deferral, with its imports and queue rows, whatever its date\./)
})

// Contract, closed in round 3. With no grab record, only the blocklist of step 5
// is skipped. The block action of step 6 still runs, and a second such fix for
// the same item across kept run folders goes to the user, so it cannot loop.
test('regressed upgrade: a regressed upgrade with no grab record cannot loop across runs', () => {
  const s = regressed().match(/If the history no longer holds the grab record[^]*?(?=\d\. Do the one block action)/)?.[0] ?? ''
  assert.ok(s.length > 20, 'no grab-record sentence')
  assert.doesNotMatch(s, /skip this step and the next one/)
  assert.match(s, /skip this step only, and still do step 6\./)
  assert.match(s, /`release not blocklisted: no history record`/)
  assert.match(s, /If a kept run folder already records a regressed-upgrade fix for the same item with no blocklist written, put the item under "Needs your decision"\./)
})

// Round 3: the known-good names leave out the new import that is rolled back
// (it is the bad release) and add the import release name of the old file (it
// is the good release, and it is no current file while the new one is).
test('regressed upgrade: the known-good names exclude the new import and include the import release name of the old file', () => {
  const b = regressed()
  const s = b.match(/Also test it against the known-good names:[^.]*\./)?.[0] ?? ''
  assert.match(s, /other than the new import that is rolled back/)
  assert.match(s, /plus the release name of the import event of the old file/)
  const s3 = flat(section('Step 3')).match(/For each such import: the known-good release names[^]*?grab event of the new import\./)?.[0] ?? ''
  assert.match(s3, /other than the new import/)
  assert.match(s3, /plus the release name of the import event of the old file/)
})

// Round 3: the routing sentence of the fail-closed preamble covers only the
// rules that name a class. Any other rule keeps its own no-fix outcome.
test('fail closed: the preamble routes by class only in the rules that name a class', () => {
  const q = flat(queueFixes().split(/^- /m)[0])
  assert.doesNotMatch(q, /Otherwise, route the item by the routing rule/)
  const routing = q.split(/(?<=\.)\s+/).filter((s) => /route the item by the routing rule/.test(s))
  assert.equal(routing.length, 1, 'the preamble routes by class in more than one sentence')
  assert.match(routing[0], /^In a rule of this section that names a class of the routing rule, route the item by the routing rule/)
})

// Round 3: a pack that a run deferred as partial is not removed as "Not wanted"
// before its held files are judged.
test('not wanted: a queue row that is a `pack-partial` deferral is judged under "Better copy" first', () => {
  assert.match(queueFix('Not wanted.'), /Not wanted does not remove a queue row that the last kept run folder records as a class \(a\) `pack-partial` deferral\. Judge its held files under "Better copy of a movie or episode" first\./)
})

// Round 3: a deferral cannot clear when the recycle bin purged the old file, so
// that item goes to the user with the setting that purged it.
test('regressed upgrade: a deferred import whose old file left the recycle bin goes to the user', () => {
  const row = subsection(section('Step 4'), 'Queue and downloads').split('\n').find((l) => l.startsWith('| Regressed upgrade |'))
  assert.match(row, /If a kept run folder records the import as a class \(a\) deferral and the old file is no longer in the recycle bin, put it under "Needs your decision", and name the recycle-bin cleanup setting\./)
})

// Round 3: undo data that names a recycle-bin path for a rollback names the
// renamed `.audit-<run id>` path, because step a renames the file and each of
// its sidecars before the new file goes to the recycle bin.
test('undo data: each rollback row names the `.audit-<run id>` path after the rename in step a, for the file and each sidecar', () => {
  const u = subsection(section('Step 5'), 'Undo data')
  const SIDECAR = /(each sidecar \(after a rollback, its `\.audit-<run id>` path after the rename in step a\)|the `\.audit-<run id>` path of each sidecar after the rename in step a)/
  for (const label of ['Replacement', '`upgraded` replacement', '`regressed-upgrade` restore']) {
    const r = u.split('\n').find((l) => l.startsWith(`| ${label} |`)) ?? ''
    assert.match(r, /the `\.audit-<run id>` path after the rename in step a/, `the ${label} row`)
    assert.match(r, SIDECAR, `the ${label} row does not name the \`.audit-<run id>\` path of each sidecar`)
  }
  const restore = u.split('\n').find((l) => l.startsWith('| `regressed-upgrade` restore |')) ?? ''
  assert.doesNotMatch(restore, /the recycle-bin path of each sidecar,/, 'the regressed-upgrade restore row names the sidecar path before the rename')
  assert.match(flat(subsection(section('Step 5'), 'Restore from the recycle bin')), /a\. Before any delete, rename the old file and each of its subtitle sidecars inside the recycle bin\. Give each one a unique name with the suffix `\.audit-<run id>`/)
})
