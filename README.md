# dotfiles

My personal dotfiles, managed by [chezmoi](https://www.chezmoi.io).

They cover three kinds of machine: my everyday Macs (personal and work), the
homelab server Mac, and agent boxes.

## Set up a Mac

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

For an existing legacy workflow, inspect the reviewed checkout and run `bash bootstrap.sh legacy` at the console. The script creates an SSH key.

After that, launchd applies this repo every hour. See
[Everyday Macs](docs/everyday-macs.md).

## Agent boxes

A machine with `role = "agent"` gets config files only: Git, the shell on a Mac,
and Claude, Codex and OpenCode. chezmoi runs no scripts there, writes no
`~/.cron`, launchd job, Homebrew file or `~/.ssh/config`, and deletes nothing.
[homelab](https://github.com/rdegges/homelab)'s Ansible owns the tools and the
jobs on those machines. `.chezmoiignore` holds the list. A Linux box works the
same way, without the zsh files. A work agent box also sets `work = true`.

Without a role, a machine is `legacy`: an everyday Mac. The hostname grants
nothing. To change a machine's role, use a fresh account, because the old
role's apps, jobs and credentials stay on disk.

Ansible also owns the dedicated Macs in homelab. If `~/.cron/ansible-managed`
exists, the session hook stops the apply before it changes anything.

## More

| Page | What it covers |
|---|---|
| [Everyday Macs](docs/everyday-macs.md) | The hourly update, SSH over port 443, and the login guard |
| [Work and homelab machines](docs/work-and-homelab.md) | The `work` and `homelab` flags, and the AWS profile |
| [Scheduled jobs](docs/scheduled-jobs.md) | The launchd jobs, their logs, and what to do when one fails |
| [Remote Control server](docs/remote-control.md) | Claude Code sessions on personal Macs from anywhere |
| [Command-line tools](docs/tools.md) | Email, asdf, and the Cloudflare CLI |
| [AI coding tools](docs/ai-tools.md) | Claude Code, Codex, OpenCode, and my skill registry |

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
Check login, locking, reboots and Homebrew bundles by hand on a real Mac.
