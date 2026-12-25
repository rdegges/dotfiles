# Work and homelab machines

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

Several things consume this pattern today: the [Himalaya email config](tools.md#email-himalaya), the `agentw` shell alias (a work-only agent server), the AWS SSO profile and the `aws` shell function (below), and gated blocks in the install/cron scripts. For example, the personal Fastmail accounts render everywhere, while the work Gmail account only renders when `work = true`.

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

## The homelab flag

A second flag, `homelab`, is true only on the homelab server Mac. It gates the
jobs of that Mac (today: the [Tailscale watchdog](scheduled-jobs.md#tailscale-watchdog-homelab-only)
and the [app updates](scheduled-jobs.md#app-updates-homelab-only)).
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
