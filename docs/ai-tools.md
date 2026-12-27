# AI coding tools

- **Claude Code** (`claude`) — installed to `~/.local/bin` via the official
  installer (`run_once_install-claude-code.sh.tmpl`).
- **Codex** (`codex`) — installed to `~/.local/bin` via the
  [official standalone installer](https://learn.chatgpt.com/docs/codex/cli)
  (`run_once_install-codex.sh.tmpl`). The daily update job runs the built-in
  `codex update`, with output in `~/.cron/logs/update.log`.
  Run `~/.local/bin/codex update` to update immediately.
- **Global rules** — `dot_agents/AGENTS.md` is the only copy. chezmoi writes it
  to `~/.agents/AGENTS.md` and links each agent's own path to it, because none of
  them reads `~/.agents/AGENTS.md` itself: `~/.claude/CLAUDE.md`
  (`dot_claude/symlink_CLAUDE.md`), `~/.codex/AGENTS.md`
  (`dot_codex/symlink_AGENTS.md`), and `~/.config/opencode/AGENTS.md`
  (`dot_config/opencode/symlink_AGENTS.md`). The links are relative, so they work
  on macOS and Linux. Keep the text agent-neutral.
  `.chezmoiremove` deletes the old `~/AGENTS.md` copy and the unmanaged
  `~/.codex/agents/*.toml` agent copies.
- **Codex skills** — Codex reads `~/.agents/skills`, not `~/.claude/skills`. For each
  linked skill, `dot_agents/skills/symlink_<name>` links
  `~/.agents/skills/<name>` to `../../.claude/skills/<name>`, so Codex reads the live
  Claude skill, not a copy. chezmoi manages only those links; the rest of
  `~/.agents/skills` belongs to the `skills` tool (`dot_agents/skills.txt`).
- **herdr** — terminal multiplexer for AI agents. The Homebrew formula is the
  `herdr` CLI. The Herdr app updates itself. The agent shells are children of `herdr-core hold`, which launchd
  owns, so a quit of Herdr.app does not end the sessions. The launch of
  Herdr.app restarts `herdr-core --hc-launchd`, a broker that owns no shell, and
  applies a staged update.
- **opencode** (`opencode`) — installed via Homebrew from homebrew-core.
  Not from upstream's `anomalyco/tap`: its `opencode` formula is still OpenCode 1, and its separate `opencode-v2` formula conflicts with core's.
  OpenCode 2 reads only `~/.config/opencode/AGENTS.md` for global rules and has no `~/.claude/CLAUDE.md` fallback, so that managed link is the only way the rules reach opencode. The OpenCode desktop app (`cask "opencode-desktop"`, the official cask from opencode.ai/download) updates itself and bundles its own opencode, while the CLI comes from homebrew-core; when the two versions differ, the app restarts the shared opencode background service (`version-mismatch`), which may interrupt a running terminal session.
- **WorkOS MCP** — on personal machines (`work = false`),
  `run_onchange_after_add-workos-mcp.sh.tmpl` registers the
  [WorkOS management MCP server](https://workos.com/docs/mcp) at user scope
  with `claude mcp add`. It does not manage `~/.claude.json`, which is Claude
  Code state. The only per-machine step is to run `/mcp` in Claude Code once and
  finish the WorkOS OAuth sign-in. The script reruns only when its text changes; if you remove the server by hand, add it back with `claude mcp add --scope user --transport http workos https://mcp.workos.com/mcp`.
- **Parallel Search MCP** — on personal machines (`work = false`), Claude Code,
  opencode, and Codex get [Parallel's Search MCP server](https://parallel.ai)
  (`https://search.parallel.ai/mcp`, tools `web_search` and `web_fetch`),
  signed with my API key (higher rate limits; calls spend the free $5/month
  credit). `run_onchange_after_setup-parallel-mcp.sh.tmpl` reads the key once
  from `op://Private/Parallel/credential` into `~/.config/parallel/api-key`
  (mode 0600), then registers the server with `claude mcp add-json --scope user`
  and `opencode mcp add --global`, because chezmoi does not own those tools'
  config files. The Codex entry is in `.chezmoitemplates/codex-config.toml`. Claude Code
  gets a `headersHelper` that reads the key file each time it connects, so the
  Claude desktop app works without a shell. opencode reads the file through
  `{file:...}`. Only Codex reads `PARALLEL_API_KEY`, which `.zshenv` exports
  from that file. No config stores the key. The only per-machine step: before
  the first apply, sign in to `op` and make sure that the `Private` vault has an
  API Credential item named `Parallel` with the key in its `credential` field.
  Until then every apply fails, and the hourly job shows `chezmoi.FAILED` in
  each new shell. The script reruns only when its text changes, so to rotate
  the key, update the 1Password item, run
  `(umask 077; rm -f ~/.config/parallel/api-key; op read op://Private/Parallel/credential > ~/.config/parallel/api-key)`,
  and open a new shell.

`run_onchange_reconcile-agent-clis.sh.tmpl` keeps exactly one copy of `claude`
and `codex` on each box: it removes stray installs from other channels (npm
globals, an extra Homebrew cask) so the managed install is the only one on PATH.

Shell aliases (see `dot_oh-my-zsh/custom/aliases.zsh.tmpl`): `cc` (claude with
permissions bypassed), `cx` (codex with approvals/sandbox bypassed), `agentp`
(herdr on the personal server), and `agentw` (herdr on the work server, defined
only when `work = true`).

Claude and Codex write to their own settings files, so chezmoi merges the managed
settings into `~/.claude/settings.json` and `~/.codex/config.toml` instead of
replacing them. Managed keys win and managed lists replace local ones. Everything
else stays, such as the Claude and Codex model and effort picked on each machine,
and Codex project trust. A key removed from the managed settings stays on
machines that have it: set it to another value, or delete it there by hand. The managed settings are in `.chezmoitemplates/`.

`.chezmoitemplates/claude-settings.json` sets `permissions.defaultMode` to `bypassPermissions`,
so every `claude` session starts in bypass mode, not only `cc`. (The CLI reads
the mode only under `permissions`; a top-level `defaultMode` is ignored.)

It sets `cleanupPeriodDays` to 3650 (about 10 years), because Claude Code
otherwise deletes session transcripts after 30 days.

It also sets `remoteControlAtStartup` to `true`, so every interactive `claude`
session starts the Remote Control bridge and I can drive it from my claude.ai
account. The `vault-agent-settings.json` profile sets it to `true` too, by
choice. As of Claude Code 2.1.322 the key does nothing for `claude -p` runs, so
scheduled print-mode runs do not start Remote Control. Each personal Mac also
runs a [Remote Control server](remote-control.md) all the
time.

`.zshenv` exports `CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS=1`.
Bypass mode still blocks a few destructive commands such as `rm -rf ~`; this
lifts that block on every box, by choice. Claude Code reads the key only from
the environment it starts in (it ignores it in any settings file), so it covers
`claude` started from a terminal or SSH, not the desktop app. Any permissions
`deny` rule (Bash, Edit or Read, as of Claude Code 2.1.322) switches the waiver
off for the session; the stricter `vault-agent-settings.json` profile keeps the
guard that way. Remove the export to get the guard back.

## Personal skill registry (rstack)

[rstack](https://github.com/rdegges/rstack) is my personal registry of Claude
Code plugins. Two kinds of machine get it, each in its own way:

- **Laptops.** These dotfiles install it on legacy Macs that are not the homelab
  Mac: the personal and the work laptop.
- **Agent boxes.** The `rstack` Ansible role in
  [homelab](https://github.com/rdegges/homelab#rstack-on-the-agent-boxes)
  installs it on `linux-agent` (Linux), `mac-agent` and `work-agent`, and updates
  it daily. The dotfiles do not declare rstack there. Where they manage
  `settings.json`, they keep the plugin entries that the role adds.

The homelab server Mac and the Linux services box never get it.

The rest of this section is about the laptops, unless it says otherwise. The
homelab README covers updates, failures and removed plugins on the agent boxes.

- **What is installed.** `.chezmoitemplates/claude-settings.json` declares the `rstack`
  marketplace at its `main` branch (with `autoUpdate`) and enables its
  plugins. Every plugin that rstack's `marketplace.json` lists is installed
  and enabled, not only `write-like-me`. Until the hook has written
  `~/.cron/rstack-plugins.txt`, or while that file cannot be read, the
  template enables only `write-like-me`. After that, it enables exactly the
  names in the file.
- **Each run.** `run_after_install-rstack.sh.tmpl` runs after each apply, so
  the hourly `chezmoi update` job runs it too. A run does these steps:
  1. It registers the marketplace if it is not registered. Then it makes sure
     that exactly one `rstack` marketplace exists, from `rdegges/rstack` at
     `main`.
  2. It fetches `main` and reads the plugin names. If one entry is not a
     plain, unique name (lowercase letters, digits, and `-`), the run fails
     and installs nothing.
  3. It writes the names to `~/.cron/rstack-plugins.txt`. It does this before
     any install.
  4. It installs, enables, or updates each plugin that `settings.json`
     already enables, at user scope. Then it makes sure that each one is
     installed and enabled.
- **New plugins take two applies.** Only chezmoi writes `settings.json`,
  because `claude plugin install` adds an entry when the file has none. The
  apply that finds a new plugin writes its name to the list file. The next
  successful apply renders the name into `settings.json`, and the script then
  installs the plugin. The hourly job runs only when the Mac is awake and on
  the network, so this can take more than two hours.
- **Failure marker.** If a step fails, the script writes
  `~/.cron/logs/rstack.FAILED` with the step and the last lines of the CLI
  output. Every new shell prints it. The apply does not fail, and Claude
  Code still starts. The next run that passes removes the marker.
- **Credentials.** The CLI clones rstack over HTTPS. The legacy `.gitconfig`
  already sends github.com credentials through `gh auth git-credential`, so
  the `gh` login must be able to read `rdegges/rstack`.
- **Plugin versions.** If a plugin sets `version` in its `plugin.json`, the
  update keeps the cached contents until that value changes, even when the
  files change.
- **Running sessions.** An install or an update changes the plugin cache. A
  Claude Code session that is already running does not load the change. Start
  a new session to use it.
- **Removed plugins.** A plugin that rstack no longer lists stays installed,
  and the next apply removes it from `enabledPlugins`. Remove it with
  `claude plugin uninstall <name>@rstack`.
- **Trust.** Whoever can merge to rstack main runs code as you on the laptops
  at their next successful apply, usually within an hour, and on the agent
  boxes within a day.
