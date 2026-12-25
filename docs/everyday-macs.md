# Everyday Macs

How a personal or work Mac (the `legacy` role) behaves after setup.

## Hourly update

After that, launchd runs `chezmoi update --force` hourly at :15 through
`~/.cron/chezmoi-update.sh` (source: `dot_cron/executable_chezmoi-update.sh`).
Output goes to `~/.cron/logs/chezmoi.log`. A failed update writes
`~/.cron/logs/chezmoi.FAILED`, and every new shell prints it in red until a
later run succeeds. To fix it, read the log and run `chezmoi update` by hand.
A run that skips because the network is down writes no marker, unless no run
has succeeded in the last 24 hours (see
[Scheduled jobs (launchd)](scheduled-jobs.md)).

## SSH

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

## Login guard

The login guard skips locking only when `defaults` exits 1 with one of these messages:

- `The domain/default pair of (/Library/Preferences/com.apple.loginwindow, autoLoginUser) does not exist`
- `Error: Could not find key 'autoLoginUser' in domain 'com.apple.loginwindow'.`

For a legacy Mac with automatic login, set an immediate password challenge and test it at the console. Until then, an hourly apply can sleep the display and report a failure.

Without a GUI session, a legacy apply installs the guard and records the deferred load in `~/.cron/logs/session-policy.FAILED`. At the next GUI login, launchd loads the guard. A changed plist for an already loaded guard also takes effect at the next login. The next successful apply with the unchanged plist and a GUI session clears the marker.
