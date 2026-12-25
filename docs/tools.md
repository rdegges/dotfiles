# Command-line tools

## Email (Himalaya)

The [Himalaya CLI](https://github.com/pimalaya/himalaya) is configured for my Fastmail accounts at `~/.config/himalaya/config.toml`. The config never stores the password — it shells out to macOS `security(1)` at runtime to read an app-specific password from the Keychain.

A second, work-only Snyk Gmail account is defined in the same config but gated behind the `work` flag (see [Work vs. personal machines](work-and-homelab.md#work-vs-personal-machines)), so it only renders on my work laptop.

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
- The daily update job (`~/.cron/update.sh`, 10:00), to update to `cf@latest`. Output goes to `~/.cron/logs/cf.log`. A failed update writes `~/.cron/logs/cf.FAILED`, and every new shell prints it in red until a later run succeeds. A run that skips because the network is down also writes this marker when the `~/.cron/logs/cf.ok` stamp is missing or more than 72 hours old (see [Scheduled jobs (launchd)](scheduled-jobs.md)).

Run `~/.cron/cf-update.sh` to update immediately.

The only per-machine step is `cf auth login`. `cf` keeps its own credentials, outside the dotfiles.
