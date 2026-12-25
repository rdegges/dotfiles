# dotfiles

My personal dotfiles, managed by [chezmoi](https://www.chezmoi.io).


## Agent boxes

A machine with `role = "agent"` gets config files only: Git, the shell on a Mac,
and Claude, Codex and OpenCode. chezmoi runs no scripts there, writes no
`~/.cron`, launchd job, Homebrew file or `~/.ssh/config`, and deletes nothing.
[homelab](https://github.com/rdegges/homelab)'s Ansible owns the tools and the
jobs on those machines. `.chezmoiignore` holds the list. A Linux box works the
same way, without the zsh files. A work agent box also sets `work = true`.

## Dedicated Mac minis (migration and rollback only)

Use [homelab](https://github.com/rdegges/homelab) for the dedicated Macs.
Keep the existing services profile active until the console handoff on mac-services.
After the handoff, the session hook stops a normal apply when it finds
`~/.cron/ansible-managed`. Keep the old checkout for rollback.
The instructions below describe the previous setup. Their agent steps no longer
work from `main`: see [Agent boxes](#agent-boxes).

Use a fresh account or reinstall macOS to change a Mac's role. A role change leaves old apps, jobs and credentials on disk. The hostname grants no privileges. An absent role selects legacy. Legacy keeps the personal, work and homelab package choices.

### Before the first apply

1. Work at the KVM console. Keep automatic login off. Put the agent on its intended isolated VLAN. Leave Screen Sharing and Remote Management off on the agent.
2. Install the Command Line Tools, Homebrew, Git, chezmoi and Oh My Zsh. Homebrew's installer requests administrator authorization. Use `brew install git chezmoi` after Homebrew is on PATH.
3. On services, run `sysadminctl -screenLock immediate -password -` in the GUI account. Enter the account password at the prompt. Run `defaults -currentHost write com.apple.screensaver idleTime -int 300`. If system sleep is enabled, run `sudo pmset -a sleep 0`.
4. Before loading the services snapshot job, connect to `smb://volcanic-nas/private` and `smb://volcanic-nas/video` in Finder. Save the credentials in Keychain and add both shares to Login Items. Follow the [mac-services runbook](https://github.com/rdegges/homelab#mac-services) to restore the Git history and enroll Obsidian Headless. Verify that a recent edit appears in `~/Vault/Personal`. Leave automatic login off until the lock checks below pass.
5. On agent, run `sysadminctl -screenLock off -password -`, `defaults -currentHost write com.apple.screensaver idleTime -int 0`, and `sudo pmset -a displaysleep 0 sleep 0`. Check `sysadminctl -screenLock status`, `defaults -currentHost read com.apple.screensaver idleTime`, `pmset -g`, and `pmset -g custom`.

### First reviewed checkout

Obtain the full commit ID independently through the review channel. In Bash at the console, set `pin` to that ID and `role` to `services` or `agent`. Run this whole block. The empty Git home isolates the clone from credential helpers, auth headers, URL rewrites and prompts. Use the same anonymous connection on the intended VLAN.

```bash
(
  set -eu
  case "$role" in services|agent) ;; *) exit 2 ;; esac
  [[ $pin =~ ^[0-9a-f]{40}$ ]] || exit 1
  src="$HOME/.local/share/chezmoi"
  [[ ! -e $src && ! -L $src ]] || exit 1
  rm -f "$HOME/.cron/$role-pull-enabled"
  scratch=$(mktemp -d)
  trap 'rm -rf "$scratch"' EXIT
  git_clean() {
    env -i PATH="$PATH" HOME="$scratch" GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 \
      GIT_ASKPASS=/usr/bin/false GIT_ALLOW_PROTOCOL=https git -c credential.helper= \
      -c http.extraHeader= -c http.followRedirects=false -c core.hooksPath=/dev/null "$@"
  }
  mkdir -p "${src%/*}"
  git_clean clone --no-checkout https://github.com/rdegges/dotfiles.git "$src"
  git_clean -C "$src" switch -C main "$pin"
  git_clean -C "$src" branch --set-upstream-to=origin/main main
  verify_pin() {
    local head dirty
    head=$(git_clean -C "$src" rev-parse --verify HEAD) || return 1
    dirty=$(git_clean -C "$src" status --porcelain --untracked-files=all) || return 1
    [[ $head == "$pin" && -z $dirty ]] || return 1
  }
  verify_pin
  chezmoi --source "$src" init --apply --promptChoice role="$role"
  verify_pin
  touch "$HOME/.cron/$role-pull-enabled"
)
```

Both roles turn off chezmoi's Git auto-commit and auto-push. After a failed first apply, fix the cause at the console. Check the same full ID and clean tree before repeating the init, post-apply check and enable step.

### Replace a checkout at a reviewed pin

At the console, set `role` to this mini's role (`services` or `agent`). Set `pin` to the full commit ID from the review channel. Run this block in Bash.

```bash
(
  set -eu
  case "$role" in services|agent) ;; *) exit 2 ;; esac
  rm -f "$HOME/.cron/$role-pull-enabled"
  [[ $pin =~ ^[0-9a-f]{40}$ ]] || exit 1
  src="$HOME/.local/share/chezmoi"
  scratch=$(mktemp -d "${src%/*}/.chezmoi-update.XXXXXXXX")
  trap 'rm -rf "$scratch"' EXIT
  cd "$scratch" || exit 1
  git_clean() {
    env -i PATH="$PATH" HOME="$scratch" GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 \
      GIT_ASKPASS=/usr/bin/false GIT_ALLOW_PROTOCOL=https git -c credential.helper= \
      -c http.extraHeader= -c http.followRedirects=false -c core.hooksPath=/dev/null "$@"
  }
  verify_pin() {
    local head dirty
    head=$(git_clean -C "$1" rev-parse --verify HEAD) || return 1
    dirty=$(git_clean -C "$1" status --porcelain --untracked-files=all) || return 1
    [[ $head == "$pin" && -z $dirty ]] || return 1
  }
  git_clean clone --no-checkout https://github.com/rdegges/dotfiles.git "$scratch/review"
  git_clean -C "$scratch/review" switch -C main "$pin"
  git_clean -C "$scratch/review" branch --set-upstream-to=origin/main main
  verify_pin "$scratch/review"
  backup="$src.replaced-$(date +%Y%m%d%H%M%S)"
  [[ ! -e $backup && ! -L $backup ]] || exit 1
  mv "$src" "$backup"
  mv "$scratch/review" "$src"
  verify_pin "$src"
  chezmoi --source "$src" apply
  verify_pin "$src"
  touch "$HOME/.cron/$role-pull-enabled"
)
```

If the hourly pull keeps refusing a dirty, diverged or misconfigured checkout, use this block to recover either mini. It keeps the old checkout as a backup. To migrate the agent Mac from detached commit `3970daf`, run the block once with `role=agent` and `pin` set to this change's merge commit or later.

The hourly job reads `~/.cron/services-pull-enabled` on services and `~/.cron/agent-pull-enabled` on agent. The enable file records a successful console apply. It provides no security boundary.

By owner choice, the agent Mac fast-forwards `main` hourly. Its GitHub token grants write access to every personal repository, including `dotfiles`, and never expires. The `dotfiles` repository has no branch protection on `main`. After a merge or direct push, the Mac runs the changes without further human review. The hourly `apply --force` intentionally overwrites hand edits to managed files. Agents should edit dotfiles in a separate clone under `~/Code` and submit changes through pull requests.

A passing pre-pull check means the checkout was clean, on `main` tracking `origin/main`, and fetched anonymously from the public HTTPS URL at pull time. The job checks the source path and both the literal and effective origin URLs. These checks catch checkout drift. They cannot establish that the Mac is uncompromised. Local agents run as the same user with permission checks off. They can edit `~/.cron/chezmoi-update.sh`, the LaunchAgent plist, the chezmoi configuration and the enable file.

### Outside Homebrew

| Services | Agent |
|---|---|
| Activate Downie 4 and Permute 4. | Homebrew installs ChatGPT, Claude, DeepSeek Harness and Obsidian. Check that `/Applications/Herdr.app` exists. |
| Install Transloader and Controller for HomeKit from the Mac App Store. Configure iCloud, HomeKit, Tailscale and required app Login Items. | Obtain Apple's signed Xcode `.xip` on a trusted Mac. Transfer it directly, expand it and place Xcode in Applications. Keep the NAS disconnected. |
| The Tailscale cask installs a privileged package. Approve it at the console. | Docker Desktop can request administrator authorization for links in `/usr/local` and optional privileged helpers. |
| Open a new interactive shell to see red `.FAILED` markers. Read the corresponding log in `~/.cron/logs`. For a failed unattended bundle, rerun `chezmoi apply` at the console. A successful retry clears the job marker. | Run `sudo xcode-select --switch /Applications/Xcode.app/Contents/Developer` and `sudo xcodebuild -runFirstLaunch`. If Xcode requests license acceptance, read it and run `sudo xcodebuild -license` interactively. Check `xcodebuild -version` and start a simulator. |
| The watchdog reports failures through markers. There is no mail enrollment. | Sign in to Claude and Codex locally. Set up Computer Use and its macOS permissions. Set up Obsidian Sync for the Personal vault. |

Of the two minis, only agent installs Claude Code and the pkms plugin.

### Accept each mini at the console

1. On services, check `launchctl print gui/$UID/com.rdegges.lock-at-login`. Run `~/.cron/lock-at-login.sh`, wake the display, and verify it asks for the password immediately.
2. Enable automatic login under supervision. Reboot three times. Record the time from the first visible desktop to the credential challenge each time. Each must be at most ten seconds. Wake the display without signing in and verify that the desktop stays locked. A user LaunchAgent starts after login, so there is a short exposure window.
3. While locked, complete a Transloader download to the NAS, exercise a HomeKit control, and verify Obsidian Sync. After unlocking, verify that five idle minutes require a password. If any check fails, turn automatic login off before leaving. Repeat after macOS changes the lock behavior.
4. Observe a scheduled services pull at :15, a Personal vault commit at :05, a watchdog check, and the 10:00 update. Inspect their logs and the vault history. Temporarily remove the pull-enable file for one scheduled run. Confirm a new shell displays `chezmoi.FAILED`, restore the file, and check recovery on the next run.
5. On agent, create `~/Code`, open Claude there, accept its trust prompt, and start a real remote session. Check the lock plist, lock script and loaded label are absent. After reboot and more than five idle minutes, run a real Computer Use action. Confirm Screen Sharing and Remote Management remain off. Check that `launchctl print gui/$UID/com.rdegges.chezmoi` shows the job loaded. Watch one pull at :15. Remove `~/.cron/agent-pull-enabled` for one run and check that a new shell displays `chezmoi.FAILED`. Restore the enable file and check that the next run clears the marker.

### Herdr on the agent mini

The Herdr CLI server starts at login without opening a terminal window. It depends on automatic login on the agent mini: without it, nothing starts after a reboot until someone logs in at the console.
Herdr 0.9.5 needs a pseudoterminal because it has no headless start for a detached server and saved SSH machines reject `herdr server`.
The login job starts the client, waits for the detached server, then hangs up the client.
Changes to the plist or wrapper take effect at the next login or kickstart.
When an hourly apply reloads the job, the wrapper leaves any running server alone.

After a reboot, check the saved SSH machine from the MacBook:

1. On the mini, run `herdr status server --json`. Check that `running` and `capabilities.detached_server_daemon` are both `true`.
2. On the MacBook, use `herdr machine status` to check that the saved machine is reachable. Open a pane on it.
3. In that pane, read a known login keychain item with `security find-generic-password -s "$service" -w >/dev/null`. Check that `echo $?` prints `0`. Repeat the same read over bare SSH and check that it exits nonzero.
4. In the pane, `launchctl managername` prints `Background` on the mini, as Herdr documents. The login job itself runs in Aqua.
5. On the mini, check that the Herdr server has no TCP listener. Check that `ls -l ~/.config/herdr/{herdr,herdr-client}.sock` shows `srw-------` for both sockets.
6. Check that an hourly reload leaves the server alone. On the mini, with the server running and the pane from step 2 still open, run `launchctl bootout gui/$UID/com.rdegges.herdr-server` and then `launchctl bootstrap gui/$UID ~/Library/LaunchAgents/com.rdegges.herdr-server.plist`. Check that `~/.cron/logs/herdr-server.log` says `already running; left alone`, that `herdr status server --json` still shows `running` and `capabilities.detached_server_daemon` as `true`, and that the pane is still open.

After a crash or an incompatible Herdr upgrade, stop any running server with `herdr server stop`.
Then run `launchctl kickstart gui/$UID/com.rdegges.herdr-server` on the mini. This also works over SSH.
If you run `herdr machine add` over SSH while the server is down, its panes lack keychain access.
Use the same stop and kickstart commands to recover.
There is no automatic restart hook because a restart ends every pane and agent on the machine.

## Legacy usage

The login guard skips locking only when `defaults` exits 1 with one of these messages:

- `The domain/default pair of (/Library/Preferences/com.apple.loginwindow, autoLoginUser) does not exist`
- `Error: Could not find key 'autoLoginUser' in domain 'com.apple.loginwindow'.`

For a legacy Mac with automatic login, set an immediate password challenge and test it at the console. Until then, an hourly apply can sleep the display and report a failure.

Without a GUI session, a legacy apply installs the guard and records the deferred load in `~/.cron/logs/session-policy.FAILED`. At the next GUI login, launchd loads the guard. A changed plist for an already loaded guard also takes effect at the next login. The next successful apply with the unchanged plist and a GUI session clears the marker.

To use these, you must do a few things first:

- Install [Homebrew](https://brew.sh)
- Install Git
- Upload a new SSH key to GitHub (so you can use SSH for this repo)
- Install [oh my zsh](https://ohmyz.sh)
- Install chezmoi

Finally, you'll want to run:

```bash
chezmoi init --apply git@github.com:rdegges/dotfiles.git
```

After that, launchd runs `chezmoi update --force` hourly at :15 through
`~/.cron/chezmoi-update.sh` (source: `dot_cron/executable_chezmoi-update.sh`).
Output goes to `~/.cron/logs/chezmoi.log`. A failed update writes
`~/.cron/logs/chezmoi.FAILED`, and every new shell prints it in red until a
later run succeeds. To fix it, read the log and run `chezmoi update` by hand.
A run that skips because the network is down writes no marker, unless no run
has succeeded in the last 24 hours (see
[Scheduled jobs (launchd)](#scheduled-jobs-launchd)).

On every machine, SSH to `github.com` goes over port 443 (`ssh.github.com`),
not port 22. Some networks drop port 22 at random, and the hourly update then
failed with `Operation timed out`. The source is
`private_dot_ssh/private_config`, which becomes `~/.ssh/config`. Its
`HostKeyAlias` uses the `github.com` key that is already in `known_hosts`, so
unattended runs do not stop at a host key prompt. bootstrap.sh still makes its
first clone over port 22, before this config exists, so run it on a network
that allows port 22.

The hourly job owns `~/.ssh/config` and overwrites it. Put machine-local hosts
in `~/.ssh/config.local`, which it includes first. If the existing
`~/.ssh/config` lacks the line `Include ~/.ssh/config.local`,
`run_once_before_preserve-ssh-config.sh` copies it once to
`~/.ssh/config.local` before the apply replaces it. If
`~/.ssh/config.local` already exists, the script stops the apply and writes
nothing. Then merge `~/.ssh/config` into `~/.ssh/config.local` by hand,
delete `~/.ssh/config`, and run `chezmoi apply` again. The copy runs only in a
full `chezmoi apply` or `chezmoi update`; `chezmoi apply ~/.ssh` runs no
scripts and replaces a hand-written config without copying it, so make the
first apply on a machine a full one.

OpenSSH uses the first value it finds for each setting, so the local file
wins. As a result, a migrated config that sets `Hostname` or `Port` for
`github.com` or under `Host *` quietly cancels port 443.


## Tests

From the repository root, run the suite in Docker.

```sh
docker run --rm --pull=always -v "$PWD:/src:ro" -w /src node:latest bash /src/tests/run-in-docker.sh
```

The driver installs its tools inside the container and tests a writable copy of the source.
The legacy matrix checks managed paths, LaunchAgent labels, nonempty hooks, and Git settings with the Darwin override.
The Docker report names each macOS skip, checks the separate Himalaya probe, and counts TODOs and private inventory skips.
GitHub Actions runs both suites on each pull request and each push to `main`: **Linux tests** runs the Docker command above, and **macOS target shells** runs the macOS cases. Merge only when both pass.
The workflow runs the macOS cases with Apple's shells and system tools and requires zero skips.
Its fidelity checks compare both shells with the recorded macOS 27.2.1 results.
Check login, locking, reboots, Homebrew bundles and VLAN access during commissioning.


## Scheduled jobs (launchd)

On macOS, per-user launchd agents run the scheduled jobs. Each job has one
`private_Library/LaunchAgents/com.rdegges.<job>.plist.tmpl`, and all of them use
the shared `.chezmoitemplates/launchagent.plist`. When an agent or the template
changes, `run_onchange_after_load-launch-agents.sh.tmpl` loads the agents again.
Each job still writes its log to `~/.cron/logs/<job>.log`.

Jobs print with `printf '%s\n'`, never `echo`. A job that puts CLI output in a
marker or mail cleans it with a function from `~/.cron/lib/text.sh`: `oneline`
for one line, or `lines` for more than one line. The shell banner removes
control characters. `tests/cron/text-lib.test.mjs` enforces
this.

If the Mac sleeps through a job's time, launchd runs the job once when the Mac
wakes. Cron skipped these runs.

Wi-Fi and DNS can take time to return after wake. The chezmoi, update, and
Claude Remote Control jobs first run `~/.cron/wait-for-network.sh`, as does
the cf script that the update job runs. The network check waits up to 60
seconds for a default route and a DNS answer for `github.com`. If the network
is still down, the job logs `network not up; skipped`, exits 0, and never
removes or rewrites an existing `.FAILED` marker. If the wait script is missing or cannot check the
network, the job runs as before.

Each successful run touches `~/.cron/logs/<job>.ok`. If no marker exists and no
run succeeded in the last 24 hours (chezmoi) or 72 hours (update, cf), the skip
writes the marker with `network check failed and no successful run in N hours`.
Right after this change deploys, no stamp exists yet. Thus the first skip can
show one "no successful run" banner, and the next successful run clears it.
Without a terminal, the chezmoi, update, and cf scripts stop a command that runs
too long (3 hours for `chezmoi update` and `brew upgrade`, less for the rest) and
write the marker. This needs `gtimeout` from coreutils, which is in the Brewfile.

A new shell also prints a yellow line when the last good chezmoi run is more
than 3 days old, or the last good update run more than 7 days old. That covers a
job that hangs or that launchd does not start, which writes no marker. After a
Mac slept for days, the line can show until the jobs catch up.
The Remote Control job never writes a marker when it skips; see [Remote Control server](#remote-control-server-personal-macs).

- To list the loaded jobs, run `launchctl print gui/$UID | grep com.rdegges`.
- To run a job now, run `launchctl kickstart gui/$UID/com.rdegges.<job>`.

The hourly chezmoi job cannot load its own agent again. After each load, the
load script keeps a copy of the plist in `~/.cron/loaded/`. If an hourly apply
changes other agents, the load script loads them and the run passes, because
the chezmoi plist equals its copy. The same rule applies to every scheduled job
that is running: if its plist equals its copy, the load script leaves it alone
and the run passes. If the plist of a running job changed or has no copy, or if
the load script cannot read the state of a job, the run fails:
`chezmoi.FAILED` shows. For a running job, `chezmoi.log` tells you to run
`chezmoi apply` by hand. A run of `chezmoi-update.sh` by hand follows the same
rules. When chezmoi runs the load script, the script loads a job that is not
loaded and reloads one that is idle.

### Daily update

One job, `com.rdegges.update`, runs `~/.cron/update.sh` daily at 10:00 and
writes `~/.cron/logs/update.log`. It replaced eight jobs. The steps, in order:

1. Homebrew: `brew update`, `brew upgrade --no-quit`, `brew cleanup --prune=30`.
2. asdf plugin repos: `asdf plugin update --all`. The installed versions stay
   pinned by `~/.tool-versions`.
3. `pipx upgrade-all`, `git pull` in `~/.oh-my-zsh`, and `codex update`.
4. `~/.cron/cf-update.sh`. It keeps its own log (`cf.log`) and marker
   (`cf.FAILED`).
5. On personal Macs, `~/.cron/tool-versions-bump.sh`, which opens a pull
   request when an asdf pin in `dot_tool-versions` is behind.

App Store apps are not in the pass: `mas upgrade` needs `sudo`. The App Store
updates them (System Settings > App Store > Automatic Updates).

A step whose tool is not installed is skipped. A failed step does not stop the
later steps. If a step fails, the job writes `~/.cron/logs/update.FAILED` with
the names of the failed steps, and every new shell prints it until a later
pass has no failure. To run the pass now, run
`launchctl kickstart gui/$UID/com.rdegges.update`.

### Tailscale watchdog (homelab only)

On the homelab server Mac (`homelab = true`, see
[Work vs. personal machines](#work-vs-personal-machines)), launchd runs
`~/.cron/tailscale-watchdog.sh` every 5 minutes, at :02, :07, and so on to :57.
In the normal case, this schedule keeps the job away from the hourly chezmoi
apply at :15. A worst-case run lasts about 4.5 minutes, so a run that starts at
:12 can still be running at :15. In that case the load script leaves the job
alone. If the plist of the job changed or has no copy, it also sets
`chezmoi.FAILED`, and the next apply tries again.

Tailscale updates stay with the App Store (or the updater of the Standalone
build). The watchdog does not update the app. It makes sure that the client is
up:

- If the Tailscale app is not running, the job starts it with
  `open -g -b <bundle id>`. Both the App Store build (`io.tailscale.ipn.macos`)
  and the Standalone build (`io.tailscale.ipn.macsys`) work.
- If the state is `Stopped` and the client is logged in, the job runs
  `tailscale up` with no flags. This is the fault in
  [tailscale/tailscale#21825](https://github.com/tailscale/tailscale/issues/21825),
  where an App Store update stops the client.
- Every other state is a failure: `NeedsLogin`, `NeedsMachineAuth`, logged out,
  still not `Running` after the fix, or output that the job cannot read. If
  `tailscale up` refuses because the node has non-default settings, that is a
  failure too. The job never guesses flags, never logs in, and never changes
  the build.

A failure writes `~/.cron/logs/tailscale-watchdog.FAILED`, and every new shell
prints it. The job also sends mail to r@rdegges.com through the himalaya
account `icloud`. Mail goes out only when the state changes. A fix or a
recovery sends one mail. The job does not wait for the network, because an
outage is what it reports.

Every outage is mailed at least once, also when its first alert cannot be
sent. `~/.cron/logs/tailscale-watchdog.state` is one line:

- `Running` when Tailscale is up.
- `<key> mailed <since>` when the alert for the outage went out.
- `<key> unsent <since>` when the alert did not go out yet.

`<key>` is the failure, for example `NeedsLogin`. `<since>` is the local time
when the job first saw the outage (`2026-11-11T17:12`), or `-` when that time
is not known. While the state is `unsent`, each run sends the alert again.
If Tailscale recovers first, the recovery mail says that the outage was never
reported, with its key and its first-seen time. The FAILED marker says when an
alert is still unsent.

The older state file held one word: `Running`, or the key of the last mail.
The job reads such a word as `<key> mailed -`, so the update sends no repeat
mail.

A deliberate `tailscale down` on the homelab Mac is undone within 5 minutes,
and each fix sends one "recovered" mail. To keep Tailscale down on purpose,
first run `launchctl bootout gui/$UID/com.rdegges.tailscale-watchdog`. The
agent comes back at the next login or the next agent change.

### App updates (homelab only)

On the homelab server Mac, launchd runs `~/.cron/app-update.sh` at 02:40, 03:40,
04:40, and 05:40. The first run that finds the Mac idle does one pass. The later
runs that night find today's `~/.cron/logs/app-update.ok` and exit.

Before it does anything, the job makes sure that the Mac is not in use. A check
that cannot give an answer counts as "in use":

- The local hour must be 02 to 05. A launchd run after a wake, outside these
  hours, exits with `outside window`.
- The network must be up (`wait-for-network.sh`).
- No file under `~/.claude/projects` or `~/.codex/sessions` changed in the last
  20 minutes.
- Nobody used the keyboard or mouse in the last 30 minutes.
- The 5-minute load average is 4 or less.

The job finds each app by its exact bundle id, never by process name. To quit
an app, it sends `kill -TERM` to the main process and waits up to 60 seconds.
It never sends SIGKILL and never uses AppleScript. Then it runs
`open -g -b <bundle id>`. The mail says "updated" only when the version in the
app's `Info.plist` changed. The job never leaves an app that it quit in a
stopped state, unless `open` fails. If an app does not come back, the job puts
it in `~/.cron/logs/app-update.down`. Each later pass writes FAILED again until
the app runs.

| App | What the job does |
| --- | --- |
| Herdr | Relaunches it when `/Applications/Herdr.app.new.noindex` exists. The agent shells are children of `herdr-core hold`, not of Herdr.app. The hold process outlives the broker. After a relaunch, launchd is its parent, and its PID and socket stay the same. The launch of Herdr.app restarts `herdr-core --hc-launchd`, a broker that owns no shell. The launch also applies the staged bundle. The job records the PID and args (with `--socket`) of each hold before the quit, and starts Herdr as soon as it exits. After the relaunch, the job waits up to 60 seconds until `Herdr.app.new.noindex` is gone, then 15 seconds for the broker. If the bundle stays, or a hold is gone or has other args, or no broker runs, the job writes FAILED. A new broker PID is not a failure. If no hold runs before the quit, the job does not relaunch Herdr. If the relaunch ends a `herdr-core connect` client in a terminal or an SSH session, the mail tells you to attach it again. The `herdr_class` line at the top of the script sets the mode: `relaunch` or `report`. |
| T3 Code, Fastmail, 1Password | Relaunch when `~/Library/Caches/<bundle id>.ShipIt/ShipItState.plist` exists and the update bundle that its `updateBundleURL` names also exists. Squirrel never deletes the plist. ShipIt moves or deletes the update bundle when it installs. After the quit, the job waits up to 120 seconds until no ShipIt for that app runs and the update bundle is gone. Then it starts the app. If the 120 seconds run out, the job waits up to 60 seconds more for ShipIt to stop, then starts the app anyway and writes FAILED. 1Password comes back locked, so `op` fails until you unlock it. On this Mac, the Squirrel probe has only been seen to fire for Claude Desktop. For T3 Code, Fastmail, and 1Password it is not measured. |
| Claude Desktop | Same as above, but only when no `claude` process runs under it and its session files and VM disk did not change in the last hour. Otherwise the mail says "skipped: session active". |
| Chrome | Report only, because a quit loses tabs. The mail tells you when the installed version differs from the running version. |
| Downie, Ghostty | Report only. The job reads the Sparkle feed (`SUFeedURL`) and tells you when a newer version is available. Ghostty's `Info.plist` has no `SUFeedURL`, so the job reads Ghostty's published feed, `https://release.files.ghostty.org/appcast.xml`. Only version numbers such as `1.4.0` count. The build labels in Ghostty's feed do not count. |
| Docker Desktop | Once a week, on Sunday (the 02:40 Sunday run is Saturday night). It also runs on any other night when `~/.cron/logs/app-update-docker.ok` is older than 8 days or missing. The job does not update Docker while a container runs. It runs `docker desktop update --quiet` (at most 20 minutes) and waits up to 10 minutes for Docker to answer again. |

The job does not update the Claude Code CLI, which updates itself.

The job sends mail to r@rdegges.com (himalaya account `icloud`) only when an app
changed, failed, or needs a relaunch by hand. A night with nothing to do sends
no mail. Warnings, such as a feed that the job cannot read, are part of the
mail but do not cause one. The "relaunch by hand" list of the last mail is in
`~/.cron/logs/app-update.reported`. A night with no failure, no change, and
the same list sends no mail. A failure, or a mail that the job cannot send,
writes `~/.cron/logs/app-update.FAILED`, and every new shell prints it. Only a
pass with no failure removes the marker. If no pass completes in 7 days, a
skipped run writes the marker and sends one mail; the 7 days count from the
last pass, or from the first skip (`~/.cron/logs/app-update.since`) when no
pass has ever completed.

launchd appends to `~/.cron/logs/app-update.log`. The run that does the pass
empties the log first. Thus the later runs of the night add one "already ran
today" line each, and the log of the pass stays.

Two variables are for a forced run by hand:

- `APP_UPDATE_ANY_HOUR=1` removes the hour limit. The busy checks still apply.
- `APP_UPDATE_MAIL_ACCOUNT=<account>` sends the mail from another himalaya
  account. Use an account that does not exist to force a mail failure.

`run_onchange_after_configure-homelab-updaters.sh.tmpl` sets Downie to check
for and install its own updates (`SUEnableAutomaticChecks` and
`SUAutomaticallyUpdate`). The script runs only when `homelab` is true. Downie
is sandboxed, and macOS can refuse access to its preferences. If the script
cannot write them, it writes `~/.cron/logs/homelab-updaters.FAILED` with the
commands to run once in Terminal. Ghostty's auto-update is a setting in its own
config file, so the script does not change it.

The jobs used to run from cron. `run_onchange_after_retire-crontab.sh.tmpl`
removes the old crontab. If it cannot (from cron, `crontab` hangs on a macOS
privacy prompt), it writes `~/.cron/logs/crontab.FAILED`. Then run
`crontab -r && rm -f ~/.cron/logs/crontab.FAILED` once by hand.

### Remote Control server (personal Macs)

On each personal Mac (`work = false`), launchd keeps a Claude Code Remote
Control server running all the time. The server shows in claude.ai/code under
the name of the Mac. When the Mac is online, you can start a session on it from
claude.ai/code or the Claude app, also when no `claude` session is open on it.
This is in addition to `remoteControlAtStartup`, which registers each
interactive session (see [AI coding tools](#ai-coding-tools)).

- The agent is `com.rdegges.claude-remote-control`. It uses the shared plist
  template with `service` set to true: `RunAtLoad` and `KeepAlive` are true, and
  `ThrottleInterval` is 60. Thus launchd starts the server at login and again
  each time that it stops, at most once a minute.
- The name is `scutil --get LocalHostName`, not the ComputerName. macOS can add
  a suffix such as " (3)" to the ComputerName when it finds a name conflict on
  the network. The LocalHostName keeps the plain name. To remove the suffix
  from the ComputerName, change the name in System Settings > General > Sharing.
- The server starts in `~/Code`, with `--spawn same-dir`. It does not start in
  `~`, because Claude Code never stores the trust of the home folder. The
  [security docs](https://code.claude.com/docs/en/security) say: "When you
  start Claude Code directly in your home directory, trust acceptance is held
  for the current session only and is not written to disk, so the prompt
  reappears on each launch." The server has no terminal for that prompt.
- `~/.cron/claude-remote-control.sh` first waits for a default route and an
  address for `github.com` from the system resolver. If the network is down,
  the script logs the skip and exits. It preserves any existing marker and mail
  state. If the helper cannot check the network, the script logs its exit code
  and continues. A lookup for `api.anthropic.com` can still fail after the
  check passes. If Claude exits with `ENOTFOUND`, the script writes the failure marker.
- Before it starts the server, the script makes sure
  that `claude` is on PATH, that the LocalHostName is a plain host name, that
  `~/Code` exists, and that `~/.claude.json` marks `~/Code` as trusted. It
  reads that file and never writes it.
- If a check fails, or if the server stops for a reason other than a stop
  command, the script writes `~/.cron/logs/claude-remote-control.FAILED`. When
  the server stops, the marker also gets the last 20 lines of the log, cleaned
  with `lines`. Every new shell prints the marker. When the server runs for 5 minutes, the script removes
  the marker. On the homelab Mac, the script also sends one mail when the server
  stops and one mail when it runs again.
- The log is `~/.cron/logs/claude-remote-control.log`. With no terminal, the
  server draws its status block again about once a second, and each copy is
  usually the same. The script sends the output of the server through a filter.
  The filter drops a status block when it is equal to the last block that it
  wrote. All other output goes to the log.
- The filter holds back at most one block. It writes that block at the next
  status block, or when the server stops. A block of more than 64 lines goes to
  the log at once. The filter has no clock, so a held block stays in it until
  the next status block. When the server stops, the script gives the filter 5
  seconds to write, and then stops it.
- The script empties the log at start when it is more than 10 MB. While the
  server runs, the script examines the size of the log every 10 minutes. If the
  log is more than 10 MB, the script empties it and writes a note in it.
  Claude Code 2.1.330 already changes its status block on each draw in two
  states. While it is Connecting, a spinner draws a new frame every 150 ms,
  which is about 17 MB a day. While it is Reconnecting, each block shows the
  time since the connection was lost. The filter cannot drop these blocks, so
  the check limits the log in these states and in any new version that does the
  same.

Each Mac needs one step by hand before the server can start. Do these steps
once:

1. Run `cd ~/Code && claude`.
2. Accept the trust prompt.
3. Exit `claude`.

Until you do these steps, the marker tells you to do them, and launchd tries
again each minute.

The load script never reloads this agent while it runs, because a reload stops
the sessions on it. Instead,
`run_onchange_after_zz-restart-claude-remote-control.sh.tmpl` restarts the server
when its plist, the shared template, or its script changes. If a file in the
`~/Code` transcript folder (`~/.claude/projects/-Users-<you>-Code`) changed in
the last 20 minutes, the restart waits. It then writes
`~/.cron/logs/claude-remote-control-restart.FAILED`, and the next apply (the
hourly job too) tries again. The restart also waits when the apply runs
inside the server, in one of the sessions it started: the script checks
whether the server's process is one of its parent processes. If it cannot
check, it waits too. A process that has left the server's process tree, for
example a tmux server started from one of its sessions, is not seen; only the
20-minute check covers it. A running server keeps its Claude Code version until it
restarts, for example at the next login.

To stop the server on one Mac, run both commands. A `bootout` alone comes back
at the next login, or at the next apply that changes a launch agent.

```bash
launchctl disable gui/$UID/com.rdegges.claude-remote-control
launchctl bootout gui/$UID/com.rdegges.claude-remote-control
```

To start it again, run `launchctl enable gui/$UID/com.rdegges.claude-remote-control`,
then `launchctl bootstrap gui/$UID ~/Library/LaunchAgents/com.rdegges.claude-remote-control.plist`.
A plain `chezmoi apply` does not start it, because the load script runs only
when a launch agent changes.

**Security.** Each session that starts from my claude.ai account runs on every
online personal Mac in `bypassPermissions` mode. This is the
`permissions.defaultMode` of `.chezmoitemplates/claude-settings.json`. The script gives the
mode with `--permission-mode`, because without the flag the server starts its
sessions in `auto` mode (as measured in Claude Code 2.1.322). A test makes sure
that the flag and the settings file have the same mode. launchd does not read
`.zshenv`, so `CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS` is not
set. Thus these sessions keep the guard that blocks commands such as
`rm -rf ~`. Anyone who controls the claude.ai account can start a session on
each of these Macs at any time.

The work laptop (`work = true`) gets no server: `.chezmoiignore` skips the plist
and the script, and the load script skips the label. If `work` changes to true
on a Mac that had the server, the load script unloads it. chezmoi does not
delete the files of an ignored target, so also delete them by hand:

```bash
rm -f ~/Library/LaunchAgents/com.rdegges.claude-remote-control.plist ~/.cron/claude-remote-control.sh
```


## Bootstrap

For an existing legacy workflow, inspect the reviewed checkout and run `bash bootstrap.sh legacy` at the console. The script creates an SSH key. Dedicated minis use the pinned HTTPS procedure above.

## Work vs. personal machines

On the legacy role, the default is the personal configuration. Work-specific config and tooling is gated behind a single `work` flag, so it only lands on machines where I explicitly opt in (e.g. my Snyk laptop).

`work` is a chezmoi data variable defined in `.chezmoi.toml.tmpl`. On `chezmoi init`, chezmoi asks once — _"Is this a work (Snyk) machine?"_ — and persists the answer to that machine's **local** config (`~/.config/chezmoi/chezmoi.toml`), which is never synced to this repo:

```toml
[data]
  work = false   # true on a work machine
```

Because the value lives in each machine's local config, the same source tree renders differently per machine. To flip an existing machine, just re-run init and answer the prompt (it only asks when the value isn't already set):

```bash
chezmoi init   # answer "yes" to the work prompt
```

To make any new item work-only, gate it on `.work` — this works in any template (`*.tmpl`), including install scripts and config files:

```
{{ if .work }}
# work-only config / packages / install steps here
{{ end }}
```

Several things consume this pattern today: the Himalaya email config (below), the `agentw` shell alias (a work-only agent server), the AWS SSO profile and the `aws` shell function (below), and gated blocks in the install/cron scripts. For example, the personal Fastmail accounts render everywhere, while the work Gmail account only renders when `work = true`.

Work-only Homebrew packages (today: `awscli`) go in `dot_brew/Brewfile.work`, not the shared `dot_brew/Brewfile`. chezmoi writes `~/.brew/Brewfile.work` only when `work = true`, and `run_onchange_install-packages.sh.tmpl` bundles it after the shared Brewfile. The hourly `chezmoi update` installs a new entry on every work machine, and the daily brew job upgrades it. The `bd` shell function shows the difference between these files and what is installed. It changes nothing: add the lines you want to keep by hand.

On work machines, chezmoi also writes one AWS SSO profile and wraps the `aws` command:

- `dot_config/aws/private_snyk-sandbox.config` becomes `~/.config/aws/snyk-sandbox.config`, and chezmoi owns that whole file. It defines `[sso-session snyk]` (Snyk's IAM Identity Center) and `[profile snyk-sandbox]` (my sandbox account `597564118722`, role `AWSPowerUserAccess`, region `us-west-2`).
- chezmoi never touches anything under `~/.aws`: not `~/.aws/config`, `~/.aws/credentials`, the caches, or the directory itself, so a symlinked `~/.aws` stays a symlink. `.chezmoiignore` ignores `.aws` on every machine. Other profiles stay as they are, and nothing in those files can stop the hourly update.
- The `aws` function in `dot_oh-my-zsh/custom/aliases.zsh.tmpl` uses `snyk-sandbox` when you give no `--profile` (or `--profile=`), and have no exported `AWS_PROFILE`, `AWS_DEFAULT_PROFILE`, or `AWS_ACCESS_KEY_ID`. A variable that is set but not exported does not count, because the CLI never sees it. Exported keys always go straight to the real binary.
- Every `snyk-sandbox` call runs with `AWS_CONFIG_FILE=~/.config/aws/snyk-sandbox.config` and `AWS_SHARED_CREDENTIALS_FILE=/dev/null`, set for that call only. That includes `--profile snyk-sandbox` and an exported `AWS_PROFILE=snyk-sandbox`. As a result, nothing in `~/.aws/config` (such as a `[DEFAULT]` section) or `~/.aws/credentials` can change the profile. The AWS CLI merges a credentials-file section into the profile of the same name, so that file is cut off too. Other profiles use your normal files.
- Before a `snyk-sandbox` call, the function runs `aws configure export-credentials`. That command fails when the session has expired, and the function then runs `aws sso login` (with `--use-device-code` over SSH) before your command. Login output goes to stderr.
- The `sso`, `configure`, `help`, `login`, and `logout` commands, `--version`, and `--help` skip that session check, even after global options such as `--region`. With no profile chosen, they also keep the CLI's own default, so `aws sso logout` and `aws configure list` act on `~/.aws/config`. To sign in to the sandbox by hand, run `aws sso login --profile snyk-sandbox`. A trailing `help` (such as `aws s3 help`) skips the check but keeps the profile, because some API calls end in a `help` value.
- Each call on `snyk-sandbox` starts one extra `aws` process (about 0.25s) to check the session. That cost is one reason the function exists only in interactive zsh. Scripts, SDKs, Terraform, and non-interactive shells use the real binary and do not see `snyk-sandbox`. For them, set `AWS_CONFIG_FILE=~/.config/aws/snyk-sandbox.config` yourself.
- `aws configure set` or `aws configure sso` with `--profile snyk-sandbox` edits the managed file, and the next hourly apply silently puts it back. To change the profile, edit `dot_config/aws/private_snyk-sandbox.config` in this repo.

### The homelab flag

A second flag, `homelab`, is true only on the homelab server Mac. It gates the
jobs of that Mac (today: the [Tailscale watchdog](#tailscale-watchdog-homelab-only)
and the [app updates](#app-updates-homelab-only)).
`chezmoi init` asks for it once, with the default `false`, next to `work`. A
machine that has not run `chezmoi init` since this flag was added has no
`homelab` key. Templates read the flag as `(index . "homelab")`, so a missing
key counts as `false`.

Two files gate each homelab job, and their lists must stay equal:

- `.chezmoiignore` skips the plist and the `~/.cron` script when the flag is
  not true.
- `run_onchange_after_load-launch-agents.sh.tmpl` skips the same labels under
  the same condition.

A homelab `run_` script is not in `.chezmoiignore`. Instead, its whole body is
inside `{{ if (index . "homelab") }}`, so it is empty on other machines and
chezmoi does not run it.

To turn the flag on, do these steps on the homelab Mac:

1. Run `chezmoi init` and answer "yes" to the homelab prompt.
2. Run `chezmoi apply`.
3. Run `launchctl print gui/$UID | grep -e tailscale-watchdog -e app-update`
   and make sure that both jobs are loaded.

To turn the flag off, set `homelab = false` in
`~/.config/chezmoi/chezmoi.toml`, then run `chezmoi apply`. The load script
then unloads the job. chezmoi does not delete the files of an ignored job, and
launchd loads every plist in `~/Library/LaunchAgents` at login. Thus you must
also delete the files by hand:

```bash
rm -f ~/Library/LaunchAgents/com.rdegges.tailscale-watchdog.plist ~/.cron/tailscale-watchdog.sh
rm -f ~/Library/LaunchAgents/com.rdegges.app-update.plist ~/.cron/app-update.sh
```

If you do not delete them, the job starts again at the next login. The load
script unloads it again only when an agent changes.

## Email (Himalaya)

The [Himalaya CLI](https://github.com/pimalaya/himalaya) is configured for my Fastmail accounts at `~/.config/himalaya/config.toml`. The config never stores the password — it shells out to macOS `security(1)` at runtime to read an app-specific password from the Keychain.

A second, work-only Snyk Gmail account is defined in the same config but gated behind the `work` flag (see [Work vs. personal machines](#work-vs-personal-machines)), so it only renders on my work laptop.

On `chezmoi apply`, a one-shot bootstrap script (`run_once_install-himalaya.sh.tmpl`) installs the himalaya binary to `~/.local/bin` via the [official installer](https://github.com/pimalaya/himalaya#pre-built-binary).

Every account except Snyk uses one Fastmail mailbox and reads one app password from the Keychain. Loading that password is the only per-machine step for these accounts:

1. Generate an app password in Fastmail under Settings, Privacy & Security.
2. Store it in the login Keychain under the service name the config expects:

   ```bash
   read -rs "?Paste app password: " PW; \
     security add-generic-password -U -s himalaya-fastmail -a rdegges@sent.com -w "$PW"; \
     unset PW
   ```

3. Verify it works:

   ```bash
   himalaya folder list
   ```

`himalaya-icloud` is read only by the temporary `~/Code/rdegges/dns` migration check, on the host that runs it.


## Toolchain (asdf)

Language runtimes and CLI tools (Python, Node, Go, uv, pipx, Bun) are managed by
[asdf](https://asdf-vm.com). asdf itself is installed via Homebrew (see
`dot_brew/Brewfile`); its data dir (`~/.asdf`) is created on first use.

Exact versions are pinned in `~/.tool-versions` (managed by chezmoi as
`dot_tool-versions`) so every machine resolves the same toolchain.

The pins move through a pull request. On personal Macs, the daily update job
runs `~/.cron/tool-versions-bump.sh`. If a pin is behind the newest release,
the script opens one pull request on the branch `bump-tool-versions` (or
updates the open one). It keeps the suffix of a pin, such as the `t` of
free-threaded Python. Merge the pull request to accept the new versions. The
hourly `chezmoi update` then installs them on every Mac
(`run_onchange_install-tool-versions.sh.tmpl`) and installs `cf` again on a
Node bump. If a version fails to install, the apply fails and the next one tries
again. On a new Mac, where the hourly job is not loaded yet, run `chezmoi apply`
again by hand. The same script then installs the skills in `dot_agents/skills.txt`, which
need Node. To move one pin by hand, edit `dot_tool-versions` and commit.


## Cloudflare (cf)

The [Cloudflare CLI](https://developers.cloudflare.com/cf/) (`cf`) is installed as an npm global on the asdf Node, because Cloudflare ships it only through npm. `~/.cron/cf-update.sh` (source: `dot_cron/executable_cf-update.sh`) does the install. Two things run it:

- `run_onchange_after_install-cloudflare-cli.sh.tmpl`, on `chezmoi apply`, when `~/.tool-versions` or the script changes. npm globals live per Node version, so a Node bump would otherwise drop `cf`.
- The daily update job (`~/.cron/update.sh`, 10:00), to update to `cf@latest`. Output goes to `~/.cron/logs/cf.log`. A failed update writes `~/.cron/logs/cf.FAILED`, and every new shell prints it in red until a later run succeeds. A run that skips because the network is down also writes this marker when the `~/.cron/logs/cf.ok` stamp is missing or more than 72 hours old (see [Scheduled jobs (launchd)](#scheduled-jobs-launchd)).

Run `~/.cron/cf-update.sh` to update immediately.

The only per-machine step is `cf auth login`. `cf` keeps its own credentials, outside the dotfiles.


## AI coding tools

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
  `herdr` CLI. Agent uses the separate `herdr-app` cask for `/Applications/Herdr.app`. Legacy Macs use the app’s own
  updater. The agent shells are children of `herdr-core hold`, which launchd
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
runs a [Remote Control server](#remote-control-server-personal-macs) all the
time.

`.zshenv` exports `CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS=1`.
Bypass mode still blocks a few destructive commands such as `rm -rf ~`; this
lifts that block on every box, by choice. Claude Code reads the key only from
the environment it starts in (it ignores it in any settings file), so it covers
`claude` started from a terminal or SSH, not the desktop app. Any permissions
`deny` rule (Bash, Edit or Read, as of Claude Code 2.1.322) switches the waiver
off for the session; the stricter `vault-agent-settings.json` profile keeps the
guard that way. Remove the export to get the guard back.

### Personal skill registry (rstack)

[rstack](https://github.com/rdegges/rstack) is my personal registry of Claude
Code plugins. Only legacy Macs that are not the homelab Mac get it: the
personal and the work laptop. The services, agent, and homelab Macs and Linux
never get it.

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
- **Trust.** Whoever can merge to rstack main runs code as you on these Macs
  at their next successful apply, usually within an hour.
