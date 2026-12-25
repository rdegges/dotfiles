# Scheduled jobs (launchd)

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
The Remote Control job never writes a marker when it skips; see [Remote Control server](remote-control.md).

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

## Daily update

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

## Tailscale watchdog (homelab only)

On the homelab server Mac (`homelab = true`, see
[Work vs. personal machines](work-and-homelab.md#work-vs-personal-machines)), launchd runs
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

## App updates (homelab only)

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
