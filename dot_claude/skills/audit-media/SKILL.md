---
name: audit-media
description: "Audit the home media library, its downloads, and the stack health, and fix what is wrong with few questions: stuck, fake, or wrong downloads in Sonarr, Radarr, qBittorrent, and SABnzbd, library files that do not work well in Infuse, Jellyfin, or Seerr (file and folder names, audio and subtitle languages, default-track flags, subtitle files, metadata matches, Seerr sync, Bazarr gaps), and the stack itself (the Gluetun VPN tunnel, torrent seeding and cleanup, usenet-first settings, and indexer and provider health in Prowlarr, SABnzbd, and Bazarr). It fixes each fault that has one clear answer and asks only for the decisions that belong to the user. Use when the user runs /audit-media, says they downloaded new media, or asks to make sure that the library works in Jellyfin, Infuse, or Seerr. Also cleans up series folders and matches, and finds leftovers of deleted media. Args: none (new media since the last audit), 'all' (whole library), 'series', 'leftovers', or a title or path."
---

# Audit media

This skill finds faults in the downloads and the library files, and fixes each fault that has one clear answer.
It asks the user only about the "Hard limits" items and the items that fail a condition of the act rule, in one list at the end.

## The stack

| App | Job | What the audit uses it for |
|---|---|---|
| Jellyfin | Media server and primary player (Jellyfin apps and web UI) | Matches, provider IDs, library scans, metadata refresh, user language settings. |
| Infuse | Primary player (Apple TV, iPhone, iPad) | Plays the files. Over SMB, it gets its own metadata from TMDB and uses the file names, the sidecar names, and the default-track flags. Through a Jellyfin share, it uses the Jellyfin metadata. |
| Seerr | Requests | Must show every library item as "available" and link to the current Jellyfin item ID. |
| Sonarr | TV and anime downloads | Episode numbering (TVDB), series type (`anime` or `standard`), original language, renames, queue. |
| Radarr | Movie downloads | Original language, renames, queue. |
| Prowlarr | Indexers | Find the indexer that served a fake release. |
| Bazarr | Subtitles | Search for missing subtitles. |
| qBittorrent | Download client | Torrent states, the network interface, the listen port, and the seed limits. Remove fake torrents and their files (through the Sonarr or Radarr queue). Remove a torrent past its seed limit through the Sonarr or Radarr queue, or, with no queue row, through `torrents/delete` with `deleteFiles=true`. |
| SABnzbd | Usenet download client | Job states in the queue and history, the health of the usenet servers, and the greeting probe of its documented endpoints. Fake jobs are removed through the Sonarr or Radarr queue. |
| Gluetun | VPN tunnel for qBittorrent and SABnzbd | The leak check, the tunnel state, the forwarded port, and the exit location (country, region, city). The audit never starts, restarts, or recreates it: the watchdog of the VPN project owns its recovery. |
| Cleanuparr | Queue cleaner | Its last cycle shows if stalled and finished torrents leave on time. |
| Muxarr | Remux-on-import tool | Its language allow-list, and its webhook in Sonarr and Radarr. |

The host, the paths, the URLs, and the API keys are not in this skill. Step 1 finds them.
This skill is public. Never write a host name, an address, a key, an account name, a provider name, a release-group name, or a library title into it. Facts about the setup go to memory and to the notes vault.

## The target state

1. **Names that Infuse can read.**
   - A movie is `Title (Year)/Title (Year) ….ext`.
   - An episode file holds `SxxEyy` and is in its season folder.
   - A sidecar is `Video.en.srt`. A forced sidecar is `Video.en.forced.srt`.
2. **Languages.**
   - Audio in the original language is required.
   - English subtitles, embedded or sidecar, are required, also for titles with English audio. The default flags obey "The track policy" in Step 4.
   - English audio for a title in a different language is wanted. It is a grab-time preference only. It never replaces a file that has the required audio and subtitles, and the skill never gives up a required track to get it. The one exception: a "Regressed upgrade" fix puts back an old file that had English audio.
   - **Wrong language** means: a file or release has no audio track in the original language, under the evidence rules in the track policy.
3. **No clutter.** See "Undo data" in Step 5.
4. **VPN.** All torrent traffic goes through the Gluetun tunnel. If the tunnel is down, no torrent traffic flows.
5. **Usenet first.** Sonarr and Radarr try usenet first. A torrent release waits for the torrent delay.
6. **Seed, then remove.** A complete torrent seeds until its seed limit. Then it leaves qBittorrent with its download data.
7. **Indexers and providers work.** An expired account or a rejected login goes to the user first.

A recorded preference in memory or the notes wins over this text.

## When to act and when to ask

Act with no question when all three of these conditions are true:

1. Evidence proves the fault. A probe, an event count, a text sample, an API record, or a log line is evidence. A name or a guess is not.
2. The target state, or a recorded preference, gives one answer.
3. The change is recoverable: undo data is recorded, and no user state is lost.
   - "The stack can download it again" does not make a change recoverable.
   - A config value that you write back is recoverable only when memory or the vault records the target value.

**Resume points.** Rename, move, remux, or upgrade an item only when no Jellyfin user has a resume point on it and no current session plays it.

- A failed read counts as a resume point.
- If Infuse reads the library over SMB, put each rename, move, remux, and upgrade under "Needs your decision". A standing answer removes this stop for the classes its words name.
- If a standing answer names upgrades, it removes this stop and the resume-point stop for upgrades only. A current session that plays the file still stops the upgrade.
- The report says that the played status of a renamed, moved, or upgraded item can reset.

**Standing answers.** Record a standing answer only when the words of the user name the class of fault. Never infer one from approvals of single items. Each entry holds the date, the class, and the exact words of the user. A standing answer for a hard-limit item covers that one item only. The report lists each standing answer that the run used, and how to revoke it.

**The only question before the report** is the Step 1 question about missing setup facts. If a condition fails, do all other work first. Then route the item by the routing rule.

**The routing rule.** It applies to the queue and library items of the rules that name a class below, never to a stack-safety check. Each other item goes under "Needs your decision".

- **(a) Temporary input:** an API read failed, a provider is at its limit, a session plays the item, a pack is still partial, or a file changed in the last 5 min. Write nothing. Record the item as deferred in the run folder, with its item ID and a reason code. These are the only reason codes: `api-read-failed`, `bazarr-limit`, `bazarr-pending`, `session-playing`, `pack-partial`, `file-changing`, `resume-point`, `cannot-probe`. Every class (a) deferral names one of them. The next run tries it again. If the same item is deferred for the same reason code in 3 kept run folders, put it under "Needs your decision".
- **(b) Structurally absent input:** take the action that the rule of the class names for that absence. Report it under "Fixed" if the action wrote something, and under "Left as is" if not.
- **(c) Setup gap:** for example, no recycle bin is set, memory records no custom format for releases with no English subtitles, that custom format has no release-group condition, or a custom format fails the parse check after an edit. The first time, put it under "Needs your decision" with the recommended setup, and record "reported <date>" in memory. After that, give only a one-line "Left as is".
- **(d) Everything else:** hard limits, account failures, stack-safety rows, the recurrence escalations, and situations that no rule covers stay under "Needs your decision".

### The deletes this skill can do

| Tag | Delete | Ruled by |
|---|---|---|
| `replaced` | Old file of an item whose replacement was imported through Sonarr or Radarr (goes to the recycle bin) | "The only copy" (a) |
| `upgraded` | Old file of a movie or episode that a better copy replaced through Sonarr or Radarr Manual Import (goes to the recycle bin) | "The only copy" (c); "Queue fixes": Better copy of a movie or episode |
| `regressed-upgrade` | New file of an import that replaced a file and fails a check that the old file passes, deleted through Sonarr or Radarr into the recycle bin | "The only copy" (d); "Queue fixes": Regressed upgrade |
| `rule-b` | Library video proven fake, corrupt, not the title, or broken | "The only copy" (b) |
| `queue-removal` | Queue removal with client data, only in the cases in "Queue fixes" | "Queue fixes" |
| `not-wanted` | "Not an upgrade" or "already imported" data that nothing seeds | "Queue fixes": Not wanted |
| `download-leftover` | Download leftover older than 24 h, outside the incomplete folder | "Library fixes": Leftovers |
| `empty-folder` | Empty media folder | "Library fixes": Leftovers |
| `mp4-original` | MP4 original after the remux checks pass | "Library fixes": MP4 that needs a flag or tag change |
| `remux-temp` | Temp file left by a failed remux, deleted in the same run | "Library fixes": MP4 that needs a flag or tag change |
| `failed-replacement` | A failed better-release replacement, deleted through Sonarr or Radarr into the recycle bin | "The only copy" (e); "Library fixes": No audio in the original language; "Queue fixes": Better copy of a movie or episode |
| `housekeeping` | Dated helper copies, and run folders past the newest 5 | "Housekeeping" |
| `seed-expired` | Imported, complete torrent and its download data, past its seed limit, after a library copy of every video file of the torrent is confirmed | "Stack fixes": Seed lifecycle |

These deletes are allowed because the owner approved each one by name. Any other delete goes under "Needs your decision".

One undo is not on this list, because it deletes no user data: "Webhook restore" in "Stack fixes" can delete the notification that this run created, when its test fails. The watchdog pause file in "Stack fixes" is not on it either: the run deletes only the pause file that it created, and that file is no user data. The guard release profile of "Regressed upgrade" is not on it either: the run deletes only a profile that it created in the same fix and that has no tag when read back, and that profile is no user data.

Step 5 lists the fix classes. Apply the three conditions to a fault that Step 5 does not list.

### Hard limits

Do these only after the user answers, and put each one under "Needs your decision" with the fix that you recommend. There are only these exceptions: the five delete cases in "The only copy", the API-key copy in "Money and credentials", the block actions in "Policy and taste", and the restarts and starts that "Restart any container" lists. The skill does those without asking, under the conditions in the bullet. An account credential is a user name, password, or token that signs in to an account; an API key here is a key that a stack app made for its own API.

- **The only copy.** Delete a library video only in one of these cases:
  - (a) `replaced`: a replacement for the same item is imported and passed Step 6.
  - (b) `rule-b`: evidence proves that the file is fake, corrupt, not the title, or broken. Do this only on a monitored item, and start a new search in the same run.
  - (c) `upgraded`: a better copy of the same movie or episode passes every check in "Better copy of a movie or episode" in "Queue fixes". Those checks run before the import, because Sonarr and Radarr delete the old file when they import the new one.
  - (d) `regressed-upgrade`: the new file of a Regressed upgrade in "Queue fixes", deleted into the recycle bin while the old file comes back.
  - (e) `failed-replacement`: a replacement that failed Step 6, deleted into the recycle bin while the old file comes back.

  The evidence for case (b):
  - **Fake:** the file has no video stream, or it is under 50 MB and claims a runtime of more than 20 min.
  - **Corrupt:** decode errors in each of three 60-second samples (start, middle, end).
    - Decode each sample from the nearest keyframe. Decode only the first video stream and the default audio.
    - A sample fails only when ffmpeg exits non-zero or reports decode errors on those streams. Timestamp, DTS, subtitle, and attachment messages do not count.
    - If the bundled ffmpeg cannot decode the codec, the result is "cannot evaluate". It is never fake or corrupt.
  - **Not the title:** two signals out of these three:
    - The runtime is more than 25% different from the Sonarr or Radarr metadata runtime. This signal does not exist when the metadata runtime is 0 or missing, or when the file name or container title names an edition (extended, director's, uncut, unrated, theatrical, TV).
    - Wrong language, as defined in "The target state".
    - The embedded title names a different title.
  - **Broken:** the only audio left is commentary.

  On an unmonitored item, a case (b) delete goes under "Needs your decision".
- **Money and credentials.** Never create, change, or enter an account credential. You can copy an existing local API key between stack apps to restore a recorded integration. Never print it, and never store it in the run folder. Report the exact error.
- **Policy and taste.** Quality profiles and scores. A new or changed custom format or release profile. An indexer or a subtitle provider that you add or remove. A Jellyfin plugin or library setting. A re-encode. A series that moves between libraries, or a change of its series type.
  - The one exception is the block actions in "Regressed upgrade" in "Queue fixes". Append only to an existing custom-format condition, or to the ignored terms of an existing guard release profile. The one create is a guard release profile with ignored terms only, and its new tag, as "Not the title" in "Regressed upgrade" says. Never create a custom format or any other release profile. Never change a score, or the profiles that score it. Record the old value as undo data: the old term list of a release profile, or the old condition value of a custom format. Record the new value in memory and in the vault runbook.
- **Remove or unmonitor a series or movie** in Sonarr or Radarr. Never offer to remove an item that never had a file. After the user approves, make sure that Seerr no longer shows it as "available".
- **Turn on monitoring** for an item.
- **VPN provider, region, and kill switch.** A change of VPN provider. Any change that turns off the firewall or the kill switch of Gluetun. A change of VPN region.
- **Restart any container.** Also start no stopped container. Never restart Jellyfin while a session is active. Never start, restart, or recreate Gluetun: the watchdog of the VPN project owns its recovery. The exceptions are all in "Stack fixes", and this is the full list:
  - The "Start a Gluetun dependent safely" procedure: the start of a dependent that has an open marker (`qbittorrent-stopped-by-audit` or `sabnzbd-stopped-by-audit`), and the stopped recreate before that start. It never starts, restarts, or recreates Gluetun.
  - One starvation restart of each app in a run, through the app's own API.
- **Outside the stack, and host-level changes.** Host-level means the OS, the NAS task scheduler, sysctl, packages, and the Docker engine. Image updates belong to update-homelab: this skill pulls no image and changes no image tag. It edits no compose file and no `.env` file: each such change is a decision for the user. Its only compose calls are the route read, the dry run, and the stopped recreate in "Start a Gluetun dependent safely", and it runs no compose `up -d`. Each container recreate in this skill uses `--pull never`. Every compose call that creates, recreates, or starts a dependent also names the Gluetun service, and never uses `--no-deps`.
- **A fix that failed two times** in one run. For wrong-language removals, the count runs across the 5 kept run folders.

## Scope

- No argument: audit the files that changed since the last audit. If no earlier audit is on record, use the last 7 days.
- `all`: audit the whole library. Tell the user how many files that is before you start.
- A title or path: audit only that item.
- `series`: audit the layout and matches of every series, even when no file changed. See "Series layout" in Step 4.
- `leftovers`: look for media that was deleted but not fully cleaned up. See "Leftovers from deleted media" in Step 4.

A full `all` run includes the `series` and `leftovers` checks. Each scope includes the stack health checks.

## Step 1: Find the setup

1. Read the memory and project notes, and the media-stack runbook in the notes vault of the user, for these facts:
   - The host that stores the media, and how to reach it.
   - The library root folders, and which Jellyfin library uses each one (movies, shows, anime).
   - How the library path maps between the host, the Jellyfin container, Sonarr, Radarr, qBittorrent, and SABnzbd, so that each command uses the path that exists where it runs.
   - How to reach the API of each app in the stack, and where each API key is.
   - The SABnzbd download folders. They come from memory, or from `get_config` for only the `misc` keys `complete_dir` and `download_dir` (`mode=get_config&section=misc&keyword=complete_dir`, and the same with `keyword=download_dir`), never the whole config: it holds the API keys.
   - How Infuse reaches the library: SMB (its own TMDB metadata) or a Jellyfin share (Jellyfin metadata).
   - The helper scripts and the run folders of earlier audits. Read a run folder that is newer than the last recorded audit for its open items. The scope still starts at the last recorded audit.
   - The recorded preferences: languages, the known-bad release groups, the custom format for releases with no English subtitles, the default quality profile for added folders, the series that need manual episode matching, and each standing answer.
   - The queue cleaner and the remux-on-import tool, if memory records them, and the language allow-list of the remux tool.
   - The open items of the last audit.
   - The VPN route: each dependent of Gluetun, that is, each container that routes through the network namespace of Gluetun (qBittorrent and SABnzbd), the tunnel interface, at least two IP-echo services, and the IP families in which the host reaches the internet. An address on an interface does not show that the host reaches the internet.
   - The Compose project, files, and service names of Gluetun and of each dependent.
   - The watchdog of the VPN project, if one exists: its pause file, its log, and its state files.
   - The port forwarding: if it is used, and its up-command, if one exists. Never record or print the VPN login.
   - The seed limits and the stalled-torrent age limit.
   - The usenet-first values that the user chose.
   - The webhook config of the remux-on-import tool. The recorded config holds no key and no secret URL.
   - The interval of each helper job: the queue cleaner and the scheduled search job.
   - The free-space pause limit of SABnzbd, and the restart count of each container at the last audit.
   - These facts are optional. A missing one never leads to the Step 1 question:
     - The endpoint list: for each SABnzbd server, the recorded endpoint list, with its source and date. Each entry is a host and a port that the provider documents for SSL or TLS. Let P be the live host with its leftmost label removed. P has at least two labels. Each listed host is P or ends in `.P`, and the docs page is served from P or a subdomain of P. If memory holds no list, build it in the run under this rule, and record it. If the rule cannot be met, build no list. Never ask about the list. When the list is built or changes, the report shows it in one line, with its source and date.
     - The control server: how to reach the Gluetun control server from inside a dependent, and where the key of its read-only role is. Read the key at run time. Send it only in the `X-API-Key` header. Pass the header to `curl -H @-` on stdin, or read the key inside the container. Never put the key in the argv of a command, and never expand it inline in the transcript. Never print it, and never put it in a URL.
     - The server filter: the VPN server filter, as region names only.
     - The asked-once items: each class, with its date and its ask.
2. If a fact is not on record, look for it on the host with read-only commands. If you cannot find it, ask the user one question that covers all the missing facts. Do not guess a host, a credential, or a path.
3. When the audit is complete, record new facts in memory and in the vault runbook, never in this skill.

Use read-only commands until Step 5. The one early write below is the only exception. SABnzbd API writes are GET calls; a GET is not read-only by itself. Run `ffprobe` from inside the Jellyfin container (`/usr/lib/jellyfin-ffmpeg/ffprobe`). Do not pull a Jellyfin image to get the tool. Read the API keys at run time. Pipe text samples. Write no file before Step 5, except the marker of the one early write.

Read container values only by name, with `docker inspect --format`. Never run a plain `docker inspect`: a full inspect holds the VPN login. Read a value from the compose files the same way: pipe their full JSON into a filter that prints only that one value, as step b of "Start a Gluetun dependent safely" does. Never print, save, or log that full JSON: it holds the VPN login too.

Before you print an error text, in any step, remove each key, each `apikey=` value, and each query string from it. This rule covers every printed error, the webhook test failure included. Prowlarr errors carry indexer URLs that hold keys.

Give only the family result (equal, different, no route, or unknown) for each IP compare. Never print an IP or a part of one. This IP rule covers the `wan_ip` and exit IP reads of the leak check, Step 5, and the report.

**The leak check.** Do it as soon as you know how to reach the host, before every other read on the host:

- Read the `NetworkMode` of each dependent (`docker inspect --format '{{.HostConfig.NetworkMode}}'`) and the ID of the current Gluetun container (`docker inspect --format '{{.Id}}'`). Read the `.State.StartedAt` of each running dependent and of Gluetun the same way (`docker inspect --format '{{.State.StartedAt}}'`).
- Read `wan_ip` in IPv4 and in IPv6: the public IP of the host, from the recorded IP-echo services, outside the tunnel.
- An IP family counts only when the host itself gets an answer for `wan_ip` in that family, or when memory records that the host reaches the internet in it. If memory records that the host reaches the internet in a family, and the host gets no answer in it, the leak check is cannot evaluate, and the family result in that family is unknown in every container. If no IP family counts, the leak check is cannot evaluate.
- Read the exit IP in each IP family that counts, inside Gluetun (`docker exec`). Read it only when `NetworkMode` is `container:<current Gluetun ID>`. An IP family that does not count is not read and not judged.
- Run the kill-switch probe inside each dependent that runs.

**Reading an IP.** A try that gives no IP address is a miss: no answer, a timeout, an HTTP error, or text that is not an IP. Each try waits at most 10 seconds. After a miss, wait 5 seconds, and try again with another recorded echo service. Make at most 3 tries in all, with at least 2 echo services. A read is missing only when all 3 tries miss. This rule covers `wan_ip` and every exit IP read.

**The family results.** Inside a container, each IP family that counts gives one result:

- **different:** the exit IP is present and different from `wan_ip`.
- **equal:** the exit IP equals `wan_ip`. In IPv6, two IPs are equal when their first 48 bits match. The home line gives each device its own IPv6 address in one network, so a full match would miss a leak.
- **no route:** the network stack of the container refuses to send in that family. One of these is enough evidence: the container has no default route in that family (`ip -4 route show default` or `ip -6 route show default` prints nothing, or, if `ip` is missing, `/proc/net/route` or `/proc/net/ipv6_route` shows no default route), or every try fails at once with a local error (network unreachable, address not available, or operation not permitted). These packets never leave the container, so nothing can leak in that family.
- **unknown:** the read is missing for any other reason, for example a timeout or an echo service that does not answer.

**The kill-switch probe.** It proves that the container cannot reach the internet outside the tunnel, on any interface. The `wan_ip` compare cannot prove this: traffic that leaves through another WAN also reads as different. Run the probe inside the dependent (`docker exec`). Take the interface names of the container from `/sys/class/net`, but only each entry that has an `ifindex` file (`/sys/class/net/<name>/ifindex` exists): `bonding_masters` is a plain file, not an interface. Or take them from `ip -o link show` with the `@ifN` suffix removed: `eth0@if112` is `eth0`. Then read the exit IP with `curl`, as "Reading an IP" says:

- The unbound read: `curl -4`.
- The tunnel read: `curl -4 --interface 'if!<tunnel interface>'`.
- The bound reads: `curl -4 --interface 'if!<interface>'` and `curl -6 --interface 'if!<interface>'`, for each interface that is not the tunnel and not loopback.

The `if!` form makes curl bind to the interface itself, so it cannot fall back to a bind of only a source address. A bound read gives no IP only when each try bound the interface and then timed out or could not connect (curl exit 28 or 7). If curl could not bind the interface (exit 45, or any other local or bind error), or a try ends in any other miss, that bound read cannot run. On a `-4` read, exit 6 (could not resolve the host) is such a miss. On a `-6` read, exit 6 means that the echo service has no IPv6 address, so that try is not a `-6` read: try another recorded echo service that has one. If no recorded echo service resolves in IPv6, the `-6` reads count toward neither pass nor unproven. A `-6` read that gives an IP on an interface that is not the tunnel is still a leak.

The probe gives one result, and prints only that result. Leak wins over unproven, and unproven wins over pass:

- **pass:** the tunnel read gives an IP that is equal to the unbound read (the positive control), and no bound read gives an IP.
- **leak:** a bound read gives an IP, in IPv4 or in IPv6. The address does not matter: each exit outside the tunnel is a leak, even when the tunnel read gives no IP.
- **unproven:** the reads cannot run (no `curl`, no `--interface` support, an interface list that cannot be read, or a bound read that cannot run), or the tunnel read gives no IP, or an IP that is not equal to the unbound read.

A `-6` bound read that gives no IP counts toward neither pass nor unproven. The tunnel carries no IPv6, so IPv6 has no positive control. The pass rests on the IPv4 reads.

**The route states.** Judge the route of each dependent with these three names. They are defined here only. Every other step uses the names and never restates them.

- **Leak:** `NetworkMode` is `host`, `bridge`, `default`, a named network, or `container:<ID>` of a running container that is not the current Gluetun. Or the family result is equal in any IP family that counts. Or the kill-switch probe gives leak. The `NetworkMode` part applies only when memory records that the dependent routes through the network namespace of Gluetun. If that is not on record, it is a missing fact for the Step 1 question.
- **Safe:** `NetworkMode` is `container:<current Gluetun ID>`, and the dependent is not stranded: a running dependent whose `.State.StartedAt` is earlier than Gluetun's `.State.StartedAt` is stranded in an old namespace, even when its `NetworkMode` names the current Gluetun ID. Compare the two values as times, not as text. Also, at least one IP family that counts is different, each other IP family that counts is different or no route, and the kill-switch probe gives pass.
- **Unproven:** the route is not a Leak, `NetworkMode` is `container:<current Gluetun ID>`, and either no IP family counts, or no IP family that counts is equal and at least one is unknown, or the family results alone meet Safe and the kill-switch probe gives unproven. Unproven is cannot evaluate. It is never a fault. It blocks every start, so step c of "Start a Gluetun dependent safely" undoes a start that ends Unproven. Otherwise it stops no running dependent.

Safe is stricter than no Leak: unknown and no route are not a Leak, but only Safe lets a dependent start. Any other route, for example `NetworkMode` on the current Gluetun with every IP family that counts no route, is none of the three names. It is not a Leak, and each check in "Stack fixes" is a fault on it.

**The one early write.** If the route of a dependent is a Leak while it runs, apply the standing stop rule of "Stack fixes" now: stop that container at once (`docker stop`), and write its marker (`qbittorrent-stopped-by-audit` or `sabnzbd-stopped-by-audit`) to the run folder, with the time and the trigger, but never an IP. If the dependent is already stopped, do not stop it, and write no new marker: the audit never starts a dependent that was stopped on purpose with no open marker. This is the only write before Step 5. Start a dependent again only in Step 5, after the VPN checks pass.

If `NetworkMode` is `container:<ID>` of a container that no longer exists, or of a stopped container that is not Gluetun, the dependent is offline. That is not a Leak, and the result is cannot evaluate. Do not stop the dependent. If the dependent runs, the watchdog reattaches it: report it, and do not fix it, as "Tunnel or route fault" in Step 5 says. If it is stopped on purpose and no open marker exists, report it. The audit does not start it.

If the leak check cannot be evaluated, do not stop a running dependent. Hold the torrent actions as "Stack fixes" says, and put the item first in the report.

## Step 2: List the files to audit

1. Find the video files in scope (`.mkv`, `.mp4`, `.m4v`, `.avi`, `.ts`, `.m2ts`, `.mov`, `.wmv`). Use the modification time and the change time, because a rename changes only the change time.
2. Skip hidden folders, `@eaDir`, `.trickplay`, and other app folders.
3. Also list the sidecar files (`.srt`, `.ass`, `.vtt`, `.sub`, `.idx`, `.nfo`) in the same folders.
4. Add the deferred files from the last audit, and every item that the last kept run folder records as a class (a) deferral, with its imports and queue rows, whatever its date.
5. Group the results by movie or by show. Large batches with one timestamp usually come from a rename, not from new downloads. Say so in the report.

## Step 3: Collect the data

1. Run `ffprobe -show_streams -show_format -of json` on each video. Record for each stream: index, type, codec, language tag, title, `default` flag, `forced` flag, `comment` and `visual_impaired` flags, channels, and height. Font attachments are streams of type `attachment`, not audio.
2. Record the link count of each video (`stat -c %h`, or `stat -f %l` on BSD and macOS).
3. Ask Jellyfin for each item: the matched title, year, season and episode numbers, and provider IDs (TMDB, TVDB, IMDb). Always pass a `userId`. Without one, Jellyfin does not list movies that are in collections.
4. Read the audio and subtitle settings of each Jellyfin user. If a user has no audio language preference, Jellyfin plays the track that has the `default` flag. Infuse does the same when it has no language setting. This makes default flags important.
5. Get the original language of each title from Sonarr or Radarr (`originalLanguage`), the languages that Sonarr or Radarr record for each file, and the metadata `runtime`, and whether each series, movie, and episode is `monitored`. Get the series type from Sonarr. A series of type `anime` uses the anime policy below, even when it is in the shows library.
6. Read the Sonarr and Radarr queues, including status messages, the download state, the protocol, and the indexer of each item. Also read:
   - For each import-blocked item, the manual-import preview and the parse result.
   - The `ffprobe` of item 1 for each video in each complete or import-blocked queue item, at the mapped path.
   - For each series or movie that has a queue item, its episode list: `hasFile`, title, air date, and absolute number.
   - For each movie or episode with an import-blocked queue item that already has a file: its quality profile (`upgradeAllowed`, the `cutoff`, and the `allowed` qualities in profile order), its movie file or episode file record (quality), and the `ffprobe` of item 1 for that file, plus every subtitle sidecar next to it.
   - For each such episode whose block reason questions the identity: the Sonarr series lookup on the series title in the parse result.
7. Read the qBittorrent torrent list: state, progress, category, save path, `added_on`, `num_complete`, and `last_activity`. Find the torrents that still hold a file in scope. Also read the client health: `dht_nodes` and `connection_status` from `/api/v2/transfer/info`, and the tracker messages (`/api/v2/torrents/trackers`) of at least two stuck torrents (all of them if fewer are stuck). Also read the share-limit preferences `max_seeding_time_enabled` and `max_ratio_enabled`, and the share-limit action.
8. Read SABnzbd with read modes only, and never with a `name=` parameter: with one, each of these modes becomes a write. Read the queue (`mode=queue`: the queue-level `paused`, and each slot's `status`, `percentage`, `cat`, and `labels`; a `cat` of `*` or `None` means no category), the failed history (`mode=history&failed_only=1&limit=50`: each slot's `status`, `fail_message`, `category`, and `completed`; only failures inside the audit's scope window count), the server status (`mode=status&skip_dashboard=1`: keep only each server's `servername`, `serveractive`, `servererror`, `serverwarning`, and `serveractiveconn`; the response also carries the API key, so never print it whole), the warnings (`mode=warnings`: each warning's `text` and `time`; right before this read, read the host clock with `date +%s` on the host), and the server list (`mode=get_config&section=servers`, piped into a filter that prints only each server's `name`, `host`, `port`, `ssl`, `enable`, `priority`, `connections`, and `quota`). The server list holds the user name of each account, so never print, save, or log the unfiltered output. Also keep the `mbleft` of each downloading slot in the queue.
9. Read the Seerr media list. Compare it with the Jellyfin movies and series by TMDB ID.
10. Read the Bazarr "wanted" lists for the items in scope, and the Bazarr provider state: which providers are at their limit.
11. For the `series` and `leftovers` checks, also read:
    - Every Sonarr series: path, title, year, TVDB ID, TMDB ID, series type, and episode file counts.
    - Every Radarr movie: path, TMDB ID, and whether it has a file.
    - Every Jellyfin series and movie: path and provider IDs (with a `userId`).
    - The folders at the top level of each library root, and the count of video files in each folder at any depth.
    - The Sonarr and Radarr history events `episodeFileDeleted` and `movieFileDeleted`, and the import events (`downloadFolderImported`), for every item.
    - The files in the qBittorrent download folders, with sizes and link counts.
    - The files in the SABnzbd download folders from Step 1, with sizes.
12. Read the resumable items of each Jellyfin user in every library: `/Items` with `userId`, `Filters=IsResumable`, `Recursive=true`, and `Fields=Path`. Also read the active sessions (`/Sessions`).
13. Read the Sonarr and Radarr `recycleBin` setting.
14. Read the Prowlarr indexer status. Use it to find out if an indexer is at its query cap before a release search, and for the Indexers row of "Stack health".
15. For suspect files only, take the three decode samples of "The only copy" in "Hard limits".
16. Read the remaining VPN values inside Gluetun: `tunnel_up` (the tunnel interface exists and is up) and `forwarded_port` (the port that Gluetun forwarded, when port forwarding is used). Read the last 200 lines of the Gluetun log. Print only the lines that match error, warning, retry, or port-forward patterns, and never the settings block. If memory records a watchdog for the VPN project, read the last 50 lines of its log as a read-only health input: each restart or recreate of Gluetun or of a dependent that it did, each paused run, and each alert that the watchdog logged about a stale pause file. Also read its state files: the attempt count and the time of the next attempt for each container. If memory records the control server, read `GET /v1/publicip/ip` from inside a dependent (`curl`, 10 s limit). Print only `country`, `region`, and `city`. The answer also holds the IP, a host name that can contain it, and coordinates. Call no other route of the control server. From `docker inspect --format`, read and print only the values that this step names. The compose file, the `.env` file, and a full `docker inspect` hold the VPN login.
17. Read the qBittorrent preferences `current_network_interface`, `listen_port`, `max_seeding_time`, and `max_ratio`. Read the `progress`, `content_path`, `seeding_time`, `ratio`, `seeding_time_limit`, and `ratio_limit` of each torrent. For each torrent past its seed limit, read its file list. Print only these fields. Never print the full preferences: they hold passwords.
18. Read from Sonarr and Radarr:
    - The health list.
    - The delay profiles: `preferredProtocol`, `torrentDelay`, `bypassIfHighestQuality`, `bypassIfAboveCustomFormatScore`, and the tags of each profile.
    - The download clients (`enable`), the indexers (`protocol` and `priority`), and `autoRedownloadFailed`.
    - The commands, with their start times.
    - The `downloadFailed` history events.
    - The notification connections. Print only the name and the kind of each one, and if it points at the remux-on-import tool. Never print the URL or the fields.
    - The count of monitored, released items with no file: the total count of `wanted/missing`, and no item list.
19. Read the Prowlarr failed queries, with their causes from the Prowlarr log.
20. Read the Bazarr health list.
21. Read the state, `ExitCode`, and `RestartCount` of each stack container, the free space of each media volume, and the logs of the helper jobs, with the time of their last cycle.
22. For each import in scope, read the Sonarr or Radarr history of its item:
    - Each `episodeFileDeleted` or `movieFileDeleted` event with the reason Upgrade, and the import event (`downloadFolderImported`) that came with it, with its download ID and release name.
    - For each old file that such an event names: its path in the recycle bin, and the `ffprobe` of item 1 on it, plus every subtitle sidecar next to it.
    - For each such import: the known-good release names, from the import or grab history. They are the release name of each current file of that series or movie other than the new import, plus the release name of the import event of the old file. Also the release group, the download ID, and the grab event of the new import.
    - The release profiles, with their tags and ignored terms, and the custom formats, with their conditions.
    - The tags, and the tag details (`tag/detail`) that list each item that uses each tag.

## Step 4: Find the faults

Examine every item for each fault in this table.

| Area | Fault |
|---|---|
| Names | A movie is not in its own folder `Title (Year)/`. The file name does not start with the folder name. An episode file has no `SxxEyy`. The season folder number does not agree with `Sxx`. Specials are not in `Season 00` or `Specials`. |
| Sidecars | An orphan subtitle is a subtitle file that has no video in its folder whose base name it can belong to. A subtitle next to its video but with a different base name is a name fault, not an orphan: neither Jellyfin nor Infuse loads it. A subtitle file with no language code (`Movie.srt`) shows as "und" in Jellyfin. A sidecar is broken when ffprobe counts zero events in it, or cannot parse it. A sidecar with an encoding other than UTF-8 is not broken. |
| Jellyfin match | The item has no provider IDs. The matched title or year is wrong. Episodes have no metadata. |
| Numbering | Sonarr uses TVDB episode order. Jellyfin uses TMDB by default. The two orders often differ for anime and old shows. Compare the episode counts per season. If the orders differ, recommend to the user the TheTVDB plugin as the first metadata source for that library. |
| Audio | The file has no audio. The only audio left is a commentary or audio-description track (a remux that filters by language can drop `zxx`, `mul`, or `mis` audio): this is missing main audio, never a default-flag fix. The file has no audio in the original language. The audio has no language tag. More than one audio track has the `default` flag. The default track does not agree with the track policy. |
| Subtitles | A foreign subtitle has the `default` or `forced` flag. The file has no English subtitle, embedded or sidecar. A full subtitle has the `forced` flag. A subtitle track holds only a watermark or an ad. |
| Format | The container is not MKV or MP4. The video codec is not H.264, HEVC, or AV1. Infuse plays these files, but Jellyfin must transcode them for the web UI. An MP4 needs a flag or tag change. |
| Seerr | An item is in Jellyfin but not "available" in Seerr. Seerr links to a Jellyfin item ID that no longer exists. An "available" item has no Sonarr or Radarr link. |

Ignore these, because they cause no fault:

- A file that has many foreign subtitle tracks but correct default flags.
- An app folder like `@eaDir`.
- A title with no English audio, when it has the original audio and English subtitles.

### Queue and downloads

Examine each Sonarr and Radarr queue item, each torrent, each SABnzbd job, and each import in scope for these faults:

| Fault | What to look for |
|---|---|
| Import blocked | A Sonarr or Radarr download is complete, and the app does not import it or shows a warning. Read the block reason, the manual-import preview, and the parse result. |
| Not wanted | The block reason says that the file is not an upgrade, or that the item already has this file. Or a blocked download for an item that has a file is proven to fail the upgrade definition in "Better copy of a movie or episode". |
| Regressed upgrade | An import in scope replaced a file: the Sonarr or Radarr history shows the old file deleted with the reason Upgrade. The new file fails a check that the old file, still in the recycle bin, passes. The checks: not the title (the runtime is more than 25% different from the metadata runtime while the old runtime is within 25%, or the guard release profile of the item should have blocked the release), lost audio in the original language, lost English subtitles (embedded or sidecar), or lost English audio. If the history shows an Upgrade delete but the old file is not in the recycle bin, no recycle bin is set, or the old file cannot be read, report the import as "cannot evaluate" under "Left as is", with the history record. No fix runs. With no recycle bin set, also route the setup gap as class (c) of the routing rule. If a read of the old file failed, defer the import under class (a) with `api-read-failed` instead. If a kept run folder records the import as a class (a) deferral and the old file is no longer in the recycle bin, put it under "Needs your decision", and name the recycle-bin cleanup setting. |
| Wrong release | The file is not the title that the queue item claims, or the app matched it to the wrong series or movie. A release from a group on the known-bad list of the user is a wrong release too. |
| Wrong language | Wrong language, as defined in "The target state". A missing English subtitle is not a queue fault. |
| Fake | A Sonarr or Radarr queue item whose download is complete or import-blocked holds a "video" smaller than 50 MB, or a folder with ads (`.txt`, `.jpg`, `.lnk`, `.exe`) and no real video. A library file under 50 MB, or an item that is still downloading, is a suspect only. A library file is fake only under "The only copy" in "Hard limits". |
| Stalled | A qBittorrent torrent is in the `error` or `missingFiles` state, or is stalled while it gets metadata. A SABnzbd job is `Failed` in the history, or is `Paused` in the queue. |
| No owner | A torrent or a SABnzbd job has no Sonarr or Radarr queue entry and no category. |

Count the identity failures for each series before Step 5.

### Series layout

Sonarr is the source of truth for series. Its series path and its TVDB ID decide the folder and the match. Seerr links a series by its TMDB ID, so the Jellyfin series needs the same TMDB ID as Sonarr.

Examine every series for these faults:

| Fault | What to look for |
|---|---|
| Folder name | The series folder is not `Title (Year)` as Sonarr names it, or it does not agree with the Sonarr series path. Two shows with the same title need the year to tell them apart. |
| Duplicate folders | Two folders hold one series (for example, `Show Name` and `Show-Name`). Jellyfin then shows two series, and Seerr links to only one. |
| Unmanaged folder | A series folder has no Sonarr series. Sonarr does not upgrade it, and Seerr has no link to delete it. |
| Missing folder | A Sonarr series path does not exist, and Sonarr imported episode files for it before. A series that is still waiting for its first download has no folder, and that is correct. |
| Loose files | Episode files are at the top of the library root or of the series folder, with no season folder. A series that Sonarr manages with season folders turned off is correct as it is. |
| Wrong library | A series of Sonarr type `anime` is in the shows library, or a `standard` series is in the anime library. The track policy and the metadata source of the library then do not fit. Step 3.5 already applies the anime policy by series type, so the user can keep the series there on purpose. Only report it. |
| Wrong match | The TVDB or TMDB ID of the Jellyfin series does not agree with the Sonarr series. Jellyfin split one series into two items, or put two series into one item. |
| No TMDB ID | The Jellyfin series has a TVDB ID only. Seerr cannot link it. |
| Seerr link | The series is in Jellyfin but not "available" in Seerr, or Seerr shows it as "available" with no Sonarr link. |

### Leftovers from deleted media

Deleted media can leave data in six places. Examine each one:

| Place | Leftover |
|---|---|
| Library folders | A movie or series folder that holds no video, only sidecars, `.nfo` files, images, or app folders. |
| Sonarr and Radarr | A series or movie whose files Sonarr or Radarr imported and that now has no file: its history has an `episodeFileDeleted` or `movieFileDeleted` event, or its path does not exist after an import. An item that never had a file is a pending request, not a leftover. Only report it: the user can have deleted it on purpose. |
| Jellyfin | An item whose path does not exist. A library scan usually removes it. |
| Seerr | An item that shows as "available", but Jellyfin has no item with its TMDB ID. |
| qBittorrent | A complete torrent in a Sonarr or Radarr category whose import is in the Sonarr or Radarr history, and whose imported library file no longer exists. It uses disk space for media that is no longer in the library. A link count of 1 alone does not prove this, because an import by copy also leaves a link count of 1. |
| Download folders | Files or folders that no torrent, no SABnzbd job, and no queue item holds. |

Give the size of each leftover, and the total disk space that the cleanup can make free.

### Stack health

Do each check in the table. Each check gives one result: pass, fault, or cannot evaluate. Each Pass cell says what a pass proves.

| Check | Pass | Fault | Cannot evaluate |
|---|---|---|---|
| VPN leak | The route is not a Leak, and no IP family that counts is unknown, as Step 1 defines them. Both hold for each dependent, and the kill-switch probe gives pass in each dependent that runs. Proves: at read time, the `wan_ip` compare shows that no traffic of a dependent leaves with the public IP of the host, in any IP family in which the host reaches the internet. The bound reads of the kill-switch probe show that a dependent cannot reach the internet outside the tunnel on any interface, so not through another WAN either. Does not prove: that no leak occurred before, that DNS does not leak, that the kill switch holds when the tunnel drops, or anything about an IP family that does not count. | The route is a Leak. The early write applies the standing stop rule. | The leak check is cannot evaluate under Step 1, an IP family that counts is unknown, the kill-switch probe gives unproven in a dependent that runs, the route through Gluetun is not on record, or `NetworkMode` points at a container that no longer exists, or at a stopped container that is not Gluetun. |
| VPN tunnel | The Gluetun-side check and the qBittorrent-side check in "Stack fixes" pass (the second reads from inside qBittorrent), and `current_network_interface` is the tunnel interface. Proves: at read time, the tunnel is up and qBittorrent is bound to it. Docker "healthy" proves nothing. | A check is a fault, or `current_network_interface` is not the tunnel interface. If the Gluetun-side check is still a fault after the last recheck of "Tunnel or route fault" in "Stack fixes", and the Gluetun log shows the same failure for each server that Gluetun tried, recommend a region change under "Needs your decision". | A value cannot be read, or a check is cannot evaluate, and no condition is a fault. |
| VPN port | `forwarded_port` equals `listen_port`, and `connection_status` is `connected`. Proves: at read time, qBittorrent listens on the forwarded port, and peers can connect to it. | The ports are different, or `connection_status` is `firewalled` or `disconnected`. | `forwarded_port` or `listen_port` cannot be read, or qBittorrent is stopped. |
| Seed lifecycle | A seed limit is set (time, ratio, or both), and no imported, complete torrent is past its effective limit under the seed-limit rules in "Stack fixes". The effective limit is the limit of the torrent (`seeding_time_limit`, `ratio_limit`), else the global one (`max_seeding_time`, `max_ratio`) when it is on (`max_seeding_time_enabled`, `max_ratio_enabled`). On a torrent, -2 means the global limit, and -1 means no limit. `seeding_time` is in seconds, and the time limits are in minutes. Proves: at read time, torrents leave qBittorrent after their seed limit. | An imported, complete torrent is more than 1 day past its effective time limit (by `seeding_time`), or its `ratio` is at least its effective ratio limit. If no seed limit is set, report it as a decision for the user. | A read fails, or qBittorrent is stopped. |
| Stalled torrents | No incomplete torrent (`progress` < 1) has zero seeds (`num_complete` is 0) and a `last_activity` older than the recorded age limit. Proves: at read time, no dead torrent holds a download slot past the limit. | An incomplete torrent (`progress` < 1) has zero seeds and no activity for longer than the recorded age limit. "Stalled" in "Queue fixes" removes it. If no age limit is on record, report the torrent. | A read fails, or qBittorrent is stopped. |
| Usenet first | In the untagged default delay profile, `preferredProtocol` is usenet and `torrentDelay` is more than 0. The usenet indexers have a better `priority` (a lower number) than the torrent indexers. Both download clients are on (`enable`). `autoRedownloadFailed` is on. The row prints `bypassIfHighestQuality` and the custom-format-score bypass (`bypassIfAboveCustomFormatScore`). Proves: a release that usenet and torrents both have waits for usenet for the torrent delay. Does not prove: that a release that meets a bypass condition waits for usenet. | A value is different from the recorded value, or, with no recorded value, from the Pass values. | A read fails. |
| Usenet servers | If SABnzbd is a dependent, check its route first: it is Safe, as Step 1 defines it. No active server (`serveractive`) has a `servererror`, and no current server warning names a server. Proves: at read time no server reports an error, and no server warning came since the last audit. Does not prove: a working connection while SABnzbd was idle. | With that route Safe, a server has an error, or a current server warning names a server. Classify it under "Classify a service failure". A connection fault then goes to "Usenet recovery" in "Stack fixes". | The status read fails, or SABnzbd is a dependent and its route is not Safe. With no tunnel, a server error is a VPN fault: never report a provider as down. |
| Indexers | Each indexer failure in the Prowlarr status, the Prowlarr failed queries, and the Sonarr and Radarr health lists classifies as Limit, with its reset time. No failure at all is a pass too. Proves: at read time, each indexer takes queries, or waits only for a known reset. | A failure classifies as Outage, Account, Local, or Unknown. | A read fails. |
| Subtitle providers | Each Bazarr provider failure, in the provider state or the Bazarr health list, classifies as Limit, with its reset time. No failure at all is a pass too. Proves: at read time, each provider takes searches, or waits only for a known reset. | A failure classifies as Outage, Account, Local, or Unknown. | A read fails. |
| Searches and imports | No search command in Sonarr or Radarr runs for more than 2 h while the command that refreshes the monitored downloads waits. Proves: at read time, searches do not block the import of finished downloads. | Search commands hold the command slots for more than 2 h, and the refresh command waits (starvation). | The commands cannot be read. |
| Helper jobs | The queue cleaner and the scheduled search job each ran within 2 times their recorded interval. The webhook of the remux-on-import tool is in Sonarr and in Radarr. Proves: at read time, the helpers run on time and the webhook exists. | A helper did not run within 2 times its interval, or the webhook is missing. If no scheduled search job is on record, or it failed its last cycle, the item goes under "Needs your decision". | A log cannot be read, or no interval is on record for a helper. |
| Disk and containers | Each stack container runs, and its `RestartCount` did not grow since the count that the last audit recorded. Free space on each media volume is more than the SABnzbd pause limit that memory records, and more than 10% of the volume. Proves: at read time, no container is down or in a restart loop, and downloads have space. | A container is stopped or restarts in a loop, or free space is less than one of the limits. | A read fails, or memory records no pause limit or restart counts. |

Rules for the table:

- Each row judges an outcome. Only the Helper jobs row judges if a helper ran.
- If a row matches both Pass and Fault, the result is fault. If a row matches both Fault and Cannot evaluate, the result is fault. If a row matches both Pass and Cannot evaluate, the result is cannot evaluate.
- Cannot evaluate is reported, with the reason. It is never counted as a pass.
- If memory records no port forwarding, leave out the VPN port row, and give the reason.
- If memory records a queue cleaner, leave out the Stalled torrents row, with the reason "covered by Helper jobs".
- After the early write, each row that reads qBittorrent (VPN tunnel, VPN port, Seed lifecycle, Stalled torrents) is cannot evaluate. Step 6 checks these rows again when qBittorrent runs again. Cannot evaluate stays only if qBittorrent does not come back.
- A Usenet first fault is a fault in "Stack health", and it goes under "Needs your decision" with the recommended value, unless memory records the target value. List the tagged delay profiles as information only. They are the policy of single series.
- A current server warning is a `mode=warnings` entry that names a server host and whose `time` is later than the host clock time of the `mode=warnings` read of the last audit. With no recorded time, use the scope window.

### Classify a service failure

Use this evidence to put each failure of an indexer, a subtitle provider, or a usenet server in one class:

- **Limit:** the message of the app says that a query or grab limit was reached, or that a provider is throttled, with a reset time. This is no fault. Give the time that the limit resets.
- **Account:** the message names a login, an API key, an account, or a subscription, or the HTTP status is 401. It goes first in "Needs your decision".
- **Outage:** timeouts, 5xx errors, DNS errors, or a bare 403 on one service while the others work. A connection fault of a usenet server (a `servererror` or a current server warning) goes to "Usenet recovery" in "Stack fixes" first. Test it again in Step 6. If the last audit also saw it, give the count of days. If it persists across 2 audits, put it under "Needs your decision". For a usenet server, the 2-audit count goes on only while "Usenet recovery" does not fix the fault. A service that fails behind a proxy outside the stack is an Outage too. Report it, and restart nothing.
- **Local:** every service fails at once. Report it only.
- **Unknown:** any other failure. It is a fault. Report it with the exact error, under the redaction rule in Step 1.

### The track policy

Use this policy to find the correct default tracks. If the user has a recorded language preference, that preference wins.

1. Select the default audio:
   - Anime (in the anime library, Sonarr type `anime`, or a Japanese animated film): Japanese. If the file has no Japanese track, use the English dub.
   - Other titles: the track in the original language. If that language is not English and the file has no English subtitle, use the English dub.
   - Never pick a commentary or audio-description track as the default audio. Find these tracks by the track title, or by the `comment` and `visual_impaired` flags.
2. Select the default subtitle:
   - If the default audio is English, set no default subtitle. An English forced subtitle keeps its `forced` flag.
   - Otherwise, use the full English dialogue subtitle. Do not use "Signs & Songs", forced, or SDH tracks for this, unless no other track exists.
3. Exactly one audio track and at most one subtitle track have the `default` flag. No foreign subtitle has the `forced` flag.

Settle an uncertain track with evidence:

- **Full or forced.** Count the events of each subtitle track with `ffprobe -count_packets`. A bitmap track counts each cue two times. Compare tracks within one codec family only: text with text, bitmap with bitmap.
  - A track with at least 40% of the event count of the largest track in the same language is full. A track under 10% is forced or signs. A track between the two goes under "Left as is".
  - A single text track in a language: at least 3 events per minute of runtime is full, and under 0.5 is forced or signs. A track between the two goes under "Left as is".
  - A single bitmap track in a language goes under "Left as is".
  - A full English subtitle that has the `forced` flag gets the flag cleared in Step 5.
- **Untagged subtitle.** Take a text sample of the first 10 to 15 minutes. Tag the track only on a clear stop-word match for one language. PGS and VobSub tracks give no text sample, so they stay untagged.
- **Untagged audio.** It gets the original language only when the Sonarr or Radarr record for that file agrees. A fictional or non-linguistic track never gets a real language tag.
- **Matching language codes.** The original language matches a track by ISO 639 language. Macrolanguage codes count as a match (zho/yue/cmn, nor/nob/nno, fil/tgl). `und` is never a match.
- **Track titles.** A track title is a reason to take a sample, not a reason to retag.

## Step 5: Fix the faults

Do the stack fixes first, then the queue fixes, then the library fixes, then the housekeeping. A tag in backticks, like `replaced`, names the delete in "The deletes this skill can do".

### Stack fixes

Do these before all other fixes.

If memory records a watchdog with a pause file for the VPN project, create the pause file right before the reads of step b of each call of "Start a Gluetun dependent safely" (the route read, the `NetworkMode` and Gluetun ID reads, and the dry run), so that the reads that gate a write and the write run under one pause. Before you create it, look for a pause file. If a pause file already exists that this run did not create, make no write: do not create the pause file, and do not delete it. Put it first in the report, with its age, and end the procedure. The outcome is "not started". Delete the pause file that this run created when that call ends, on every exit path. Report a pause file you could not create or delete. The watchdog does not clear a pause file, and a forgotten one stops all repair. Memory records whether the watchdog alerts on a stale one. Create it at no other time: while it exists, the watchdog repairs neither Gluetun nor a dependent.

**The standing stop rule.** Whenever any read, from Step 1 to Step 6, finds a Leak in the route of a dependent while it runs, stop that dependent at once (`docker stop`) and open its marker: `qbittorrent-stopped-by-audit` for qBittorrent, `sabnzbd-stopped-by-audit` for SABnzbd. The marker records the trigger: the `NetworkMode`, an equal IP family, or the kill-switch probe. After each such `docker stop`, the early write in Step 1 included, read the `.State.Status`, `.State.ExitCode`, and `.State.Error` of the dependent, each with `docker inspect --format`. If it is not stopped on purpose, put it first in the report, and say that the watchdog will bring it up through compose. The early write in Step 1 is this rule applied before Step 5. This rule is the only text that stops a dependent for a Leak. One other stop exists, and it is not a leak response: step c of "Start a Gluetun dependent safely", which undoes its own start.

**Stopped on purpose.** A container is stopped on purpose when its status is `exited`, its `ExitCode` is 0, 137, or 143, and its `State.Error` is empty. A `docker stop` of a running container usually leaves it so, and the standing stop rule reads the state back. The watchdog uses the same rule: it leaves such a container stopped, and it brings up a Gluetun or a dependent that is stopped in any other way, for example one that is `created`, or one with `State.Error` set. The audit makes no write that leaves a dependent in a state the watchdog would start, unless the audit has already proven the route the dependent would have once started.

If the leak check gave cannot evaluate, hold the queue and seed torrent actions until the qBittorrent-side check passes. Put the item first in the report. The hold does not stop qBittorrent.

These fixes use two checks. Each check does its own fresh reads, as "Reading an IP" in Step 1 says:

- **The Gluetun-side check:** `tunnel_up` is true, and fresh reads inside Gluetun meet Safe in each IP family that counts. The `NetworkMode` part of Safe and of Unproven does not apply. If Gluetun is stopped, or `tunnel_up` is false, the check is a fault, even when a read is unknown. It can run while qBittorrent is stopped. The kill-switch part of Safe and of Unproven does not apply either: the probe runs inside a dependent.
- **The qBittorrent-side check:** a fresh `NetworkMode` read and fresh reads inside qBittorrent, in each IP family that counts, show that the route of qBittorrent is Safe. The same check on any dependent is the dependent-side check.

Each check passes on Safe and is cannot evaluate on Unproven. If a value that the check needs cannot be read (the state of Gluetun, `tunnel_up`, or `NetworkMode`), the check is cannot evaluate, unless a value that was read already makes it a fault. Any other result is a fault. A check fails only on a fault. Cannot evaluate is never a pass and never a fail. It never starts a dependent. It stops a dependent only in step c of "Start a Gluetun dependent safely". Both checks obey the IP rule in Step 1.

- **Start a Gluetun dependent safely.** This procedure covers qBittorrent and SABnzbd, one dependent per call. It is the only text that can start, restart, or recreate qBittorrent, and the only text that can start a dependent that was stopped on purpose. Each start path calls it, and no other text repeats its steps. It starts only a stopped dependent, and it never starts, restarts, or recreates Gluetun. It has exactly three outcomes, and every caller handles all three: "started", "stopped again", and "not started".
  - **a.** Run it only when the Gluetun-side check passed in this run, and an open marker of the dependent exists. With no open marker, the dependent was stopped outside the audit: never start it. The outcome is "not started". Also run it only when every open marker of the dependent has a stop time, and the start time of the dependent (`docker inspect --format '{{.State.StartedAt}}'`) is not later than the latest stop time. If either is not true, do not start the dependent, keep the marker open, and report it. The outcome is "not started". If any open marker of the dependent holds the note "stopped again by the procedure", or has a trigger that is the kill-switch probe, missing (no trigger), or unreadable, do not start it. The audit starts a dependent at most once per open marker, and the Gluetun-side check does not run the kill-switch probe. Keep the marker open, put it under "Needs your decision" with the recorded trigger, and end the procedure. The outcome is "not started".
  - **b.** First read the route that compose gives the dependent, on the host, with `docker compose -p <project> -f <files> config --format json | python3 -c 'import json,sys; print(json.load(sys.stdin)["services"]["<dependent service>"]["network_mode"])'`. The watchdog brings a dependent up through compose, so this is the route that the dependent gets if the watchdog starts it. The read prints one value, and the unfiltered output is never printed, saved, or logged. Only an exit code of 0 and a value of exactly `service:<gluetun service>` pass. If the read fails, its output cannot be parsed, the `network_mode` key is missing, or the value is anything else, make no write: do not start the dependent, and do not run the dry run or the recreate. Keep the dependent stopped. This branch makes no write, so a dependent that `docker stop` left stopped on purpose stays so, and the watchdog leaves it alone. Keep the marker open, put it under "Needs your decision" as a compose routing fault, and end the procedure. The outcome is "not started". If the route read passes, read the `NetworkMode` of the dependent and the current Gluetun ID, both with `docker inspect --format`. If `NetworkMode` is `container:<current Gluetun ID>`, start the dependent with `docker start`. If not, first run the same recreate as a dry run: `docker compose -p <project> -f <files> up --dry-run --no-start --pull never <gluetun service> <dependent service>`. If the dry run fails, its output cannot be read, or it names a Recreate, Create, or Start for the Gluetun container, do not recreate: the real `up` would recreate Gluetun and leave it created but not running, which strands each running dependent. A changed Gluetun config and a moved Gluetun image tag both show here. Keep the dependent stopped, keep the marker open, put it under "Needs your decision" as a compose routing fault, and end the procedure. The outcome is "not started". If the dry run names no Recreate, Create, or Start for the Gluetun container, recreate the dependent stopped, in one `up` that names Gluetun: `docker compose -p <project> -f <files> up --no-start --pull never <gluetun service> <dependent service>`. Because the dry run named no change to Gluetun, this `up` leaves Gluetun as it is. Never add `--no-deps` here: on Compose 2.20.1 it leaves `NetworkMode` as `service:<gluetun service>`, and the dependent cannot start. If compose cannot recreate it stopped, do not recreate it: keep the dependent stopped, keep the marker open, put it under "Needs your decision" as a compose routing fault, and end the procedure. The outcome is "not started". Then read `NetworkMode` again. If it is now `container:<current Gluetun ID>`, start the dependent with `docker start`. If it is still not, do not start it, keep the marker open, put it under "Needs your decision" as a compose routing fault, and end the procedure. The outcome is "not started". The route read proved that the recreated dependent routes through the Gluetun namespace, so step e applies to it.
  - **c.** Do the dependent-side check. If it does not pass (a fault or cannot evaluate), stop the dependent (`docker stop`) to undo this start, keep the marker open, and write the time of this stop into it as its stop time. Next to the stop time, write the note "stopped again by the procedure" and the result of the failed dependent-side check: the Leak trigger (the `NetworkMode`, an equal IP family, or the kill-switch probe), or "cannot evaluate". Report the result. The outcome is "stopped again".
  - **d.** If the dependent-side check passes, keep the dependent running, and write the start time into the marker. The outcome is "started". For qBittorrent, then read `current_network_interface`. If it is wrong, do not stop qBittorrent. Put it under "Needs your decision" as a qBittorrent setting.
  - **e.** Last, on every path, read the `.State.Status`, `.State.ExitCode`, and `.State.Error` of the dependent, each with `docker inspect --format`. If it does not run and is not stopped on purpose, the start failed: for example, the stopped recreate of step b left it `created`, or a `docker start` failed and set `State.Error`. A `docker stop` does not change a `created` container, and no call makes a container stopped on purpose without a start. So make no other call on it. Keep the marker open, write the state into it, and put the item first in the report. The watchdog can bring the dependent up once Gluetun is healthy and no pause file exists. It then starts on the Gluetun namespace, a route that this procedure proved before the write: step b writes only after the route read gave `service:<gluetun service>`, and starts only on `container:<current Gluetun ID>`. The outcome is "not started". The next audit finds such a start from the start time, as the marker bullet says.
- **Leak.** If a dependent ran, the standing stop rule stopped it and opened its marker. Then do the Gluetun-side check. If it passes, run "Start a Gluetun dependent safely" for the dependent. If it fails, use "Tunnel or route fault", which runs the procedure after a later pass. Report the outcome ("started", "stopped again", or "not started").
- **qBittorrent stopped by an earlier audit.** This applies when a kept run folder has a `qbittorrent-stopped-by-audit` marker with no start time (an open marker). A marker that holds a start time no longer counts. When a step writes a start time into the marker, it writes it into every open marker. Each step that stops qBittorrent and writes a marker writes the stop time into it: the `State.FinishedAt` of qBittorrent (`docker inspect --format '{{.State.FinishedAt}}'`), read right after the stop. Write each start time the same way, from `State.StartedAt`, so that every time in the marker comes from the clock of the Docker host. This rule covers every stop and every start of qBittorrent in this skill, the early write in Step 1 and step c of "Start a Gluetun dependent safely" included. If a time that a compare needs cannot be read, do not start qBittorrent, and report it. If more than one marker is open, the latest stop time counts. If an open marker has no stop time, do not start qBittorrent: put it under "Needs your decision". SABnzbd follows this bullet and its marker rules in the same way, with its own marker, `sabnzbd-stopped-by-audit`, and its dependent-side check.
  - If qBittorrent is stopped, first read its start time (`docker inspect --format '{{.State.StartedAt}}'`). If it is later than the stop time in the open marker, a person or a different tool started qBittorrent after the audit stopped it: write the start time into the marker, with the note "started outside the audit", do not start qBittorrent, and report it. Otherwise, do the Gluetun-side check. If it passes, run "Start a Gluetun dependent safely". If it fails, use "Tunnel or route fault". After "started", nothing more is needed. After "stopped again" or "not started", the marker stays open, and the audit does not start qBittorrent again in this run: report the outcome. If it is cannot evaluate, the audit does not start qBittorrent, and the marker stays open: report it.
  - If qBittorrent runs, a person or a different tool started it. First write the start time into the marker, with the note "started outside the audit". The audit will not start this qBittorrent after a later stop by the user. Then do the qBittorrent-side check. If it passes, nothing more is needed. On a Leak, the standing stop rule stops qBittorrent and writes a new marker. On any other fault, leave qBittorrent running, and use "Tunnel or route fault". If it is cannot evaluate, leave qBittorrent running, and report it.
- **Interface only.** If qBittorrent runs with no open marker, the Gluetun-side check and the qBittorrent-side check pass, and the only false condition of the VPN tunnel row is `current_network_interface`, do not use "Tunnel or route fault", and do not stop qBittorrent. Put it under "Needs your decision" as a qBittorrent setting.
- **Tunnel or route fault.** The watchdog of the VPN project owns the recovery of Gluetun, and of a dependent that is offline or stranded. Use this bullet when the Gluetun-side check is a fault, or when the dependent-side check of a running dependent is a fault that is not a Leak, for example when it is offline or stranded, as Step 1 defines them:
  1. Stop no dependent for it: only the standing stop rule stops a dependent, on a Leak. Hold the queue and seed torrent actions while the qBittorrent-side check does not pass.
  2. If Gluetun is stopped on purpose, the watchdog leaves it stopped. Put it under "Needs your decision", and skip steps 3 and 4.
  3. Make sure that no pause file of this run exists, so that the watchdog can act. If there is a pause file that this run did not create, the watchdog cannot act: put it first in the report, with its age, and skip step 4. Read the watchdog log and its state files again, as Step 3 does: what it did, its attempt count, and when its next attempt is due. If memory does not record a watchdog, put the Gluetun repair under "Needs your decision".
  4. Recheck at most 3 times, 5 minutes apart: the Gluetun-side check, and the dependent-side check of each running dependent. You can do the queue and library fixes that need no torrent action between the rechecks. After the Gluetun-side check passes, run "Start a Gluetun dependent safely" once for each dependent that has an open marker and that no call tried in this run, and report each outcome ("started", "stopped again", or "not started"). Stop the rechecks when every check passes.
  5. If a check is still a fault after the last recheck, put it first in the report, with what the watchdog log and state files show. Each open marker stays open. The next audit checks again.
- **Usenet recovery.** Use this bullet when the Usenet servers row is a fault classed Outage, Local, or Unknown. It holds only the probe and the decision.
  - **Cannot evaluate, no write.** The result is cannot evaluate when the Gluetun-side check did not pass in this run, when SABnzbd is a dependent whose route is not Safe, or when "Tunnel or route fault" applies.
  - **The probe.** Run `docker exec -i <sabnzbd container> python3 -I - <endpoints> < <skill folder>/nntp_greeting_probe.py`. Copy nothing into the container or onto the host. Run one probe command for each failing server (one with a `servererror` or a current server warning). Pass that server's live endpoint first, then the endpoints on its own list, without the live one if it is listed. Give each endpoint as `<host>:<port>`, separated by spaces. The probe takes at most 10 endpoints. With more, it cannot run. Run the command with a tool timeout of at least 30 s × the endpoint count + 60 s. The probe prints the line of each endpoint as soon as that endpoint is done. If the command times out, each endpoint with no line is unprobed. The probe opens TLS with a certificate and host-name check. It reads only the greeting, sends `QUIT`, and never signs in. It prints only the host, the port, the class, and the median time in ms, and never the greeting text. A probe that cannot run gives cannot evaluate.
  - **The classes.** Each endpoint gets one class:
    - up: a 200 or 201 greeting in each of 3 tries.
    - busy: a 400 greeting, or a 502 greeting that names a connection limit, in each try.
    - down: each try fails with DNS, refused, no route, timeout, a certificate error, or a 502 greeting that does not name a connection limit.
    - flaky: any other mix.
    - unprobed: the command timed out before the probe printed a line for the endpoint.
  - **What a pass proves.** At probe time, through the tunnel, the endpoint answered with a valid certificate for its name. It does not prove a login, that articles are there, or speed.
  - **The decision.** Decide for each failing server on its own, with its own live endpoint and its own list. Use the first case that applies, in this order:
    1. The list is not empty, and the live endpoint is not on it: this is a new class, asked once.
    2. The live endpoint is unprobed: the result is cannot evaluate.
    3. There is no endpoint list, or the list is empty: report the class of the live endpoint only. Never say "every listed endpoint is down", and never start the two-audit item of Step 7.
    4. The live endpoint is up, busy, or flaky: the classes of "Classify a service failure" apply.
    5. The live endpoint is down, and another listed endpoint is up: report "switch available".
    6. The live endpoint is down, and no listed endpoint is up, but at least one listed endpoint is not down: report "no switch available", with each class. The 2-audit count of Outage applies.
    7. Every endpoint on the list is down: report it with the exit location.
  - **Asked once.** The item goes under "Needs your decision" one time. Memory records its class, its date, and its ask. Each later run gives it one "Left as is" line, as in "Port mismatch".
- **Port mismatch.** Do this only after the Gluetun-side check and the qBittorrent-side check pass. If memory records a port-forward mechanism, report its failure first. Write `listen_port` through the qBittorrent API (`/api/v2/app/setPreferences`) only when no mechanism exists, or when it failed. Record the old value. Read `connection_status` again after the write. If memory records no mechanism, add one "Left as is" line that recommends the port-forward up-command of Gluetun. Do not repeat it as a decision item in each run.
- **Seed lifecycle.** Remove each imported, complete torrent that is past its effective limit under these seed-limit rules (`seed-expired`):
  - `seeding_time` is in seconds, and `seeding_time_limit` and `max_seeding_time` are in minutes. Convert before you compare.
  - On a torrent, -2 means "use the global limit", and -1 means "no limit". A -1 torrent is never seed-expired.
  - A global limit counts only when `max_seeding_time_enabled` or `max_ratio_enabled` is on.
  - The ratio rule is `ratio >= limit`. The "1 day past" grace applies only to the time limit.
  - If memory records a limit that is different from the live one, use the later of the two, and report the drift. Use the later of the two only when both the live limit and the recorded limit are set. If either one is off or -1, no seed limit is set: report it as a decision for the user, and remove nothing.

  First make sure that every video file of the torrent is safe:
  - Each video file has an import record with the download ID of the torrent.
  - Each video file has a library copy at the imported path, outside the save path of the torrent.
  - The size of each copy is the same. If the remux-on-import tool changed the file after the import, the ffprobe duration agrees within 1 s instead.

  If a video file of the torrent has no proven copy, skip the torrent and report it. If another torrent in qBittorrent has the same content path (cross-seed), skip the torrent and report it. With a queue row, remove the torrent through the Sonarr or Radarr queue (`removeFromClient=true`, `blocklist=false`). With no queue row, use qBittorrent `torrents/delete` with `deleteFiles=true`. The report says "the cleanup failed" or "the cleanup does not cover this torrent". If no seed limit is set, report it as a decision for the user.
- **Usenet first.** Check only the untagged default delay profile. If memory records the target value, write it back. Give the old and the new value in the report. If memory records no value, put the fault under "Needs your decision" with the recommended value. The answer of the user becomes the recorded value: record it in memory. The next run then fixes the drift with no question.
- **Service failures.** Act on each class as "Classify a service failure" in Step 4 says. A connection fault of a usenet server (a `servererror` or a current server warning) goes to "Usenet recovery" first. The 2-audit count goes on only while that does not fix the fault.
- **Starvation.** Restart each app at most one time in a run, through its own `system/restart` API, not through Docker. After the restart, queue again only item-scoped searches, with explicit episode or movie IDs. Queue them one at a time, each after the last one finishes. Never queue a backlog-wide missing or cutoff search again: the scheduled search job owns those. If starvation comes back in the same run, report it, and name the class of the indexers behind the slow searches.
- **Webhook restore.** If the webhook of the remux-on-import tool is missing in Sonarr or Radarr, restore it only when all of these are true:
  - Memory records its config.
  - The recorded config holds no key and no secret URL.
  - The container of the tool runs and answers.

  Read the key live from the source app, under "Money and credentials". After the create, call the notification test endpoint of the app. If the test fails, delete the notification that this run created, and report it under the redaction rule in Step 1.
- **Scheduled search job.** If no scheduled search job is on record, or it failed its last cycle, put it under "Needs your decision", with a recommendation to set one up. Give the count of monitored, released items with no file. Never start a missing-items search instead.
- **Report only.** A failed helper job, a stopped container, a restart loop, or low disk: report it. Never rerun a failed helper job. Start no stopped container other than the starts that "Restart any container" lists.

### Queue fixes

A check in a queue fix uses only values that Step 3 read. A value that Step 3 did not read, or could not read, makes the check cannot evaluate. So does a set of names that the check needs but that is empty. A check that cannot be evaluated runs no write of its fix: no import, no delete, no blocklist, no config append. A rule can name a narrower result for one such input, and then that rule wins. In a rule of this section that names a class of the routing rule, route the item by the routing rule in "When to act and when to ask", and name the missing input: a failed read is class (a) with `api-read-failed`, a probe of a file that changed in the last 5 min is class (a) with `file-changing`, and a value that does not exist is class (b). In any other rule, a check that cannot be evaluated writes nothing, and the item keeps the outcome that rule names when its fix does not apply.

All removals go through the Sonarr or Radarr queue, with `skipRedownload=true`. Then the audit starts its own single search. Run searches one at a time, and only for monitored items. Name the Prowlarr indexer that served each removed release in the report.

"Remove and block" means `blocklist=true`, with `removeFromClient` set as follows. Apply the client-fault rule first. Use `removeFromClient=true` for usenet jobs, fakes (no video, an executable, or ads), and incomplete torrents. Use `removeFromClient=false` for every other complete torrent, so that it keeps seeding.

If the recorded seed cleanup does not act on torrents that have no queue row, keep those torrents seeding anyway. Report them one time, with a count, as one policy item. Name the Prowlarr indexer. "Seed lifecycle" in "Stack fixes" removes such a torrent only after its seed limit.

- **Import blocked, identity proven.** All of these must be true: the title and year agree, the parse result and the preview agree on one episode for each file, ffprobe shows a real video of normal length, and the file has audio in the original language. For a block reason that questions the identity ("matched by ID", "unexpected considering"), the episode title or the air date in the file name must also agree, for every series. Then use Manual Import by download ID, with explicit IDs. Import only into episodes or movies that have no file. For an episode or a movie that has a file, see "Better copy of a movie or episode". Set `importMode` explicitly: `copy` for torrents, `move` for usenet. With hardlinks on, the imported file has a link count of 2. The seeding guard then defers its edits until the torrent is gone.
- **Import blocked, identity not proven.** If the parse API does not give one episode for the file, map the file by its title, air date, and absolute number against the episodes that have no file. If the mapping finds exactly one episode, and ffprobe shows a real video of normal length with audio in the original language, import the file into that episode with Manual Import, explicit IDs, and the `importMode` above. If the parse API and the mapping both fail, the identity is not proven. A file that maps to an episode that already has a file counts as not proven, unless a path in "Better copy of a movie or episode" proves it, or the block reason is "not an upgrade" or "already imported". Otherwise, remove and block the item (`queue-removal`). Then start a search if the item has no file. If Step 4 counted more than 3 identity failures for a series, make no removals for that series, and put it under "Needs your decision". For a series that memory marks for manual matching, put the unmatched items under "Needs your decision", with no blocklist.
- **Better copy of a movie or episode.** A download for a movie or an episode that already has a file replaces that file only when it is an upgrade. It is an upgrade when all of these are true:
  - Its quality is the same as or higher than the quality of the current file, in the order of the quality profile of the item. Take the new quality from the Manual Import preview or the parse API, and the old quality from the movie file or episode file record. A release name alone is not evidence.
  - The title and year agree, and the ffprobe runtime is within 25% of the Sonarr or Radarr metadata runtime.
  - ffprobe shows a real video of normal length, with audio in the original language.
  - It keeps each required track, and English audio if the current file has it.
  - If the current file has English subtitles, the new file has them too, embedded or as an English sidecar in the download.
  - Its quality is higher and the current file is below the cutoff of the quality profile, or its quality is the same or higher and it adds a required track that the current file does not have, embedded or as a sidecar.

  Before the import, the resume-point rule must pass, with any standing answer applied. If the Infuse-over-SMB stop applies and no standing answer names upgrades, route the item as class (d). If a Jellyfin resume point or a playing session blocks it, defer it under class (a) with `resume-point`. A failed read defers it with `api-read-failed`. A resume point never blocklists a release.

  A file of lower quality that adds a track is not an upgrade: "Not wanted" applies.

  An episode must also pass the other checks of "Import blocked, identity proven". For a block reason that questions the identity ("matched by ID", "unexpected considering"), one of these two paths proves the series instead:
  - Path A, a unique title: the Sonarr series lookup on the series title in the parse result of the release name returns exactly one series, and it has the TVDB ID of this series. Or the episode title or the air date in the file name agrees.
  - Path B, a runtime pattern: all of these are true.
    - The release holds at least 3 files for the series.
    - The runtime of each file is within the tolerance of the file that is now on its episode. The tolerance is 1 min or 2% of that runtime, whichever is larger.
    - The longest and the shortest of those current files differ by more than 3 times the largest tolerance.
    - Each current file passes the 25% metadata runtime check itself.
    - No current file came in through path B, so path B never builds on path B. The Manual Import record names the path.

  On both paths, the parse result and the preview agree on one episode for each file, and each file passes the 25% metadata runtime check. If no path passes, the identity is not proven: "Import blocked, identity not proven" applies. It removes and blocks the download (`queue-removal`), and the current file stays. Report it under "Fixed" as "identity not proven; current file kept".

  This rule does not apply when the block reason is "not an upgrade" or "already imported": "Not wanted" applies. If the block reasons include "not an upgrade" or "already imported", "Not wanted" applies, whatever the other reasons are. It applies only when the quality profile of the item has `upgradeAllowed` on and the new quality is `allowed` in it. An upgrade imports only when Sonarr or Radarr has a recycle bin set. With none, route the item as class (c) of the routing rule.

  Record the old file first (see "Undo data"). Then use Manual Import by download ID, with explicit IDs, for that one file only, and the `importMode` above. Sonarr or Radarr replaces the old file (`upgraded`). If the queue row is still there after the import, remove it with `blocklist=false`, and `removeFromClient=false` for a complete torrent. In a pack, judge each file by itself, and leave a file that fails. If a check is proven to fail for a single-file download, "Not wanted" applies. In a pack from which any file was imported, never blocklist the release: remove the queue row with `blocklist=false` and `removeFromClient=false`, and report each file left behind under "Left as is". If any file of the pack is held because a check cannot be evaluated, do not remove the queue row: defer the pack under class (a) of the routing rule with `pack-partial`. A pack that is still downloading or still importing is deferred under class (a) with `pack-partial` too. If a check cannot be evaluated, the item stays held: defer it under class (a) with `api-read-failed`. A codec that the bundled ffprobe cannot read is a deferral with the reason code `cannot-probe`.

  If the new file fails Step 6, run "Restore from the recycle bin" with the delete tag `failed-replacement`.
- **Regressed upgrade.** Fix it with no question when Step 4 finds it and no current session plays the item. If a session plays it, try again later in the run. If a session still plays the item at the end of the run, defer it under class (a) of the routing rule, with the reason code `session-playing`. The fix puts back the file that the item had, so the resume-point rule and its Infuse stop do not apply.

  If lost English subtitles is the only failed check, it is not yet a regression. First read the Bazarr provider state (Step 3 item 10). If Bazarr shows a provider at its limit, the check cannot be evaluated: defer the item under class (a), with the reason code `bazarr-limit`. If not, start the Bazarr search for the new file, as in "Missing English subtitles" in "Library fixes". If the search finds an English subtitle, it is not a regression. If the search has not finished at the end of the run, defer the item under class (a) with `bazarr-pending`. Only a search that ends with no English subtitle makes it a lost-English-subtitles regression.

  Do these steps in this order:
  1. Record the undo data (see "Undo data").
  2. Do steps a and b of "Restore from the recycle bin", with the delete tag `regressed-upgrade`.
  3. Do steps c and d of "Restore from the recycle bin".
  4. Do step e of "Restore from the recycle bin", with the `episodeFileDeleted` or `movieFileDeleted` history record of the old file. Then read the item again. If the delete unmonitored it, put it under "Needs your decision", and leave it unmonitored.
  5. Mark the release that caused the regression as failed through the Sonarr or Radarr history (`/history/failed`). This blocklists it. Do this every time. "A fix that failed two times" in "Hard limits" stops a loop. When `autoRedownloadFailed` is on (Step 3 item 18), marking the release failed starts the app's own search. Count it as the one search for the item in this run, and start no other. When it is off, start no search. The restored file is the item's file. If the history no longer holds the grab record of the release, `/history/failed` cannot run. Then keep the restore, skip this step only, and still do step 6. Report the item under "Fixed" with the note `release not blocklisted: no history record`. If the same item regresses again, "A fix that failed two times" applies. If a kept run folder already records a regressed-upgrade fix for the same item with no blocklist written, put the item under "Needs your decision".
  6. Do the one block action of the reason. If the new file fails more than one check, use the first reason in this list:
     - **Not the title:** add an ignored term to the guard release profile of the item. A guard release profile is a release profile that is tagged only for that series or movie. Before you save the term, test it against the bad release name: it must match. Also test it against the known-good names: the release name of each current file of the series or movie other than the new import that is rolled back, plus the release name of the import event of the old file. None of them can match. If that set of names is empty or was not read, the test cannot be evaluated: save no term, and the blocklist of step 5 is the only action. If a known-good name matches, save no term. The blocklist of step 5 is the only action: report it under "Left as is". If the tests pass, append the term to the existing guard release profile. If the item has no guard release profile, create one in this order. (1) Create the tag `<series-or-movie-slug>-guard`. (2) Prove from the tag details of Step 3 item 22 that no item uses it: no release profile, delay profile, indexer, download client, notification, or other item. If the tag is in use, route it as class (c), and save nothing. (3) Create the release profile with this ignored term only and with that tag, in the same create call. (4) Read the profile back. If it has no tag, delete it at once, and route it as class (c). Never save a release profile with no tag: an untagged release profile applies to every series or movie. Add the tag to this item only. Record the profile ID and the tag as undo data. If the same item regresses again for not the title, put it under "Needs your decision". Never put the group on a group list: an identity failure never counts toward a group list.
     - **Lost English subtitles:** append the release group to the existing release-group condition of the custom format for releases with no English subtitles. Do this only when that group caused lost-English-subtitles regressions in two different releases (two download IDs), in this run or in the kept run folders. Regressions for other reasons do not count. If not, the blocklist of step 5 is the only action. If memory records no custom format for releases with no English subtitles, or that custom format has no release-group condition, the blocklist of step 5 is the only action, and the gap is a setup gap: route it as class (c). If Step 3 did not read the release name that caused the regression or the release name of the old file, the check below cannot be evaluated: save no append, and the blocklist of step 5 is the only action. After the edit, send two release names to the Sonarr or Radarr parse API. The release name that caused the regression must match that custom format. The release name of the restored old file must not match it. If either check fails, write back the old condition value from the undo data. Then the blocklist of step 5 is the only action, and the custom format is a setup gap: route it as class (c) one time for that custom format, not for each item. In Sonarr and Radarr, a release matches a custom format only when it matches at least one condition of each condition type. So a saved edit does not prove that the block works.
     - **Lost audio in the original language, or lost English audio:** the blocklist of step 5 is the only action.

     A placeholder group name (none, unknown, or a "no group" tag) never goes on a group list. For a lost-English-subtitles regression from such a release, the blocklist of step 5 is the only action.

  These block actions are the only config writes of this fix. "Policy and taste" in "Hard limits" limits them.
- **Not wanted.** If the block reason of Sonarr or Radarr says that the file is not an upgrade, or that the item already has this file, remove the queue row, and the download data that nothing seeds (`not-wanted`). Do not blocklist it. A complete torrent keeps seeding, as above. If another blocked download for an item that has a file is proven to fail the upgrade definition in "Better copy of a movie or episode", remove and block it (`queue-removal`). Blocklist only on a check that is proven to fail. If a check cannot be evaluated, the item stays held: defer it under class (a) of the routing rule with `api-read-failed`. Not wanted does not remove a queue row that the last kept run folder records as a class (a) `pack-partial` deferral. Judge its held files under "Better copy of a movie or episode" first.
- **Wrong release, wrong language, fake.** Remove and block (`queue-removal`). Then start a search if the item has no file. Wrong language is as defined in "The target state". If the kept run folders show a wrong-language removal for the same item, put the second one under "Needs your decision".
- **Bad release groups.** The known-bad list belongs to the user, and only the user adds a group to it. If one group failed two times in the run folders, for fake, executable, or not-the-title reasons, propose it under "Needs your decision" as an addition to the known-bad list. Cite the two run folders, and recommend a custom format. Wrong-language and identity failures never count toward this. The one exception to the proposal is the lost-English-subtitles append in "Regressed upgrade", which the skill does by itself.
- **Stalled.** Apply the client-fault rule. If the client is healthy and the Stalled torrents row of "Stack health" is a fault for the incomplete torrent (`progress` < 1), remove and block it (`queue-removal`). Then start a search if the item has no file. If not, put the item under "Left as is".
- **Failed SABnzbd job.** If the history shows no new grab or search for the item, start one search. Do this for monitored items only.
- **No owner.** If the identity rule maps the download to an item with no file, use Manual Import. If not, apply the leftover rules in "Library fixes".

### Restore from the recycle bin

This procedure undoes a replacement and puts back the old file. The caller names the delete tag: `failed-replacement` or `regressed-upgrade`. Do these steps in this order:

a. Before any delete, rename the old file and each of its subtitle sidecars inside the recycle bin. Give each one a unique name with the suffix `.audit-<run id>`, and record those paths in the undo data. Then the new file cannot collide with the old file when it goes into the recycle bin.
b. Delete the new file through Sonarr or Radarr, with the delete tag of the caller.
c. Move the old file and each of its sidecars back to their old paths, without the suffix.
d. Rescan.
e. Take the item of each restored file from the item ID of its history record, never from the file name. If the rescan maps a file to a different item, move it back to the recycle bin, and put the item under "Needs your decision".

### The client-fault rule

A stuck or stalled state does not prove that a release is dead. Fix the client through the stack fixes first. Then read its health again. If `dht_nodes` is 0, `connection_status` is `disconnected`, or at least two stuck torrents share one tracker error, report the client fault and do not remove or blocklist these torrents while it holds. A usenet server connection or login error (a `servererror` in the server status, or a current server warning), or a queue-level `paused` of true (a manual, scheduled, or disk-full pause), is a client fault too: report it, and do not remove or blocklist failed SABnzbd jobs while it holds. Marking a grab failed through `/history/failed` blocklists it and starts a re-search, so treat that as a removal.

### Library fixes

- **Seeding guard.** Do this before each `mkvpropedit` edit (flags or language tags). If the link count of the file is more than 1, or a qBittorrent torrent still holds the file, do not edit the file. Record the file as deferred, and give the cause: the edit changes the data of the seeding torrent, and a recheck downloads those pieces again and undoes the fix. The next audit corrects the file. A usenet import is a move with no seeding, so a file that only SABnzbd downloaded passes the guard when its link count is 1.
- **Import guard.** Do not edit or remux a file that changed in the last 5 minutes, or that changed after your probe. Probe it again later in the run.
- **Default and forced flags on MKV files.** Use `mkvpropedit`. It edits only the header and takes seconds. Edit one file at a time. The selector `track:N` is the ffprobe stream index + 1. If `mkvpropedit` is not installed, run it in a small throwaway container (`alpine` with `apk add mkvtoolnix`) that mounts the library.

  ```sh
  mkvpropedit "/media/Movies/Title (2024)/Title (2024).mkv" \
    --edit track:2 --set flag-default=0 \
    --edit track:3 --set flag-default=1 \
    --edit track:5 --set flag-default=0 --set flag-forced=0
  ```

- **Missing language tags on MKV tracks.** Use `mkvpropedit --set language=<code>`. Do this only when the language is certain by the evidence rules of the track policy. If you are not sure, leave the tag and report it under "Left as is".
- **MP4 that needs a flag or tag change.** Do these steps in this order:
  1. Apply the resume-point rule first. Then apply the seeding guard.
  2. Use `mkvmerge` (a stream copy) to write a hidden temp file in the same folder.
  3. Compare the stream count, the codecs, the languages, and the duration (within 1 s) with the MP4.
  4. Set the default, forced, and hearing-impaired flags explicitly, and compare them with the track policy.
  5. Rename the temp file to the final name.
  6. Delete the MP4 (`mp4-original`).
  7. Start a rescan in Sonarr or Radarr. Then run the Seerr sync.
  8. If the remux failed, delete the temp file in the same run (`remux-temp`).
- **Missing English subtitles.** Start a Bazarr search for the item. For a title with English audio, defer the search while a Bazarr provider is at its limit. If the search fails, put the item under "Left as is" with what you tried.
- **No audio in the original language.** You can start one interactive grab only when all of these are true:
  - The release search shows the release as `approved`, with no `rejections`, and its `languages` include the original language.
  - A `recycleBin` is set in Sonarr or Radarr.
  - The resume-point rule passes.
  - No Prowlarr indexer is at its query cap. If one is, report a deferral.
  - It is the only release search for the item in this run.

  The old file is the `replaced` delete. If the replacement fails Step 6, run "Restore from the recycle bin" with the delete tag `failed-replacement`.
- **Missing main audio, or a corrupt file.** First read the language allow-list of the remux tool. If the tool strips the main audio again, make no delete and no search, and report it. If not, and the item is monitored, delete the file through Sonarr or Radarr (`rule-b`) and start a search. Do not delete while a current session plays the file; probe it again later in the run. Before the search, read the item again. If the delete unmonitored it, put it under "Needs your decision" and leave it unmonitored. On an unmonitored item, put it under "Needs your decision".
- **Subtitle files.** A subtitle next to its video with a wrong base name: rename it to the base name of the video. A subtitle with no language code: use the text-sample rule of the track policy, then add the code. Orphans and broken sidecars: move them to `<run folder>/orphans/`. A broken sidecar also gets a Bazarr search.
- **Name faults.** Use only the Sonarr or Radarr rename function, or its move option, so that their records stay correct. Apply the resume-point rule. Then make sure that the Jellyfin match is still correct.
- **Jellyfin metadata.** Refresh an item that has no match. Then start a library scan.
- **Jellyfin series match from Sonarr.** If the Jellyfin series has a wrong match or no TMDB ID, apply the match with the exact TVDB or TMDB ID that Sonarr has (on Jellyfin: `/Items/RemoteSearch/Apply/{id}`). Do this only when Sonarr gives the ID. Pair the Jellyfin series with the Sonarr series by path, never by title. Then run the Seerr `jellyfin-full-scan` job.
- **Seerr sync.** After renames, moves, and upgrades, run the Seerr `jellyfin-full-scan` job. Set a Seerr item to unknown only when the item is truly missing from Jellyfin: it is not only unmatched (no provider IDs), and it is not a series that has only a TVDB ID.
- **Series folders.** Change the series path in Sonarr with the option that moves the files, under the resume-point rule. Then use the Sonarr rename function for the episode files. For duplicate folders, keep the folder that Sonarr manages. First import each episode that exists only in the other folder with Sonarr Manual Import, into episodes that have no file. An episode that is a real video in both folders goes to "Needs your decision". Never delete a folder that still holds a video file. The `empty-folder` delete is only for folders with no video.
- **Unmanaged folder.** Add it to Sonarr or Radarr unmonitored, with no search and the recorded default profile. Do this only when the lookup returns exactly one match whose title and year agree. If not, put it under "Needs your decision".
- **Leftovers.**
  - An empty media folder holds, at any depth (season folders included), nothing but sidecar files, `.nfo` files, images, and app folders, and no Sonarr or Radarr item has that path. Move its subtitles, `.nfo` files, and images to `<run folder>/orphans/`. Then delete only the app folders, and then the folder (`empty-folder`).
  - Delete a download leftover that no torrent, no SABnzbd job, and no queue item holds, when it is older than 24 h and outside an incomplete folder (`download-leftover`).
  - A torrent of deleted media goes to "Needs your decision".
  - Give the size of each leftover.
- **Format.** Only report a container or codec that Jellyfin must transcode.

### Housekeeping

- **Helper scripts.** Keep one copy of each helper script. It takes the run ID as an argument, holds no key, and is outside the media share. Before you delete the dated copies (`housekeeping`), do the reproduce test, but only for a read-only script, one that only reads and plans: run the single copy and the newest dated copy on the same current inputs, and compare their plan output. Never run a script that writes (an edit, a removal, a move, or a delete) for this test. Keep its dated copies and report them. If the diff is empty, delete the dated copies. If the outputs differ, or either script fails, keep the dated copies and report it.
- **Run folders.** Rotate the run folders to keep the newest 5 (`housekeeping`). Never delete a run folder that holds an open `qbittorrent-stopped-by-audit` or `sabnzbd-stopped-by-audit` marker (a marker with no start time).

### Undo data

- The run folder is on the host, outside the media share. It holds no key.
- Create nothing under the library roots or the media share except library content.
- Make no config backup by default. The report gives the old value of each setting that you changed.
- Record this data in the run folder for each class of change:

| Class | What to record |
|---|---|
| Flag or tag edit | Before-values |
| Rename or move | Old and new path |
| Manual Import | Download ID, item IDs, mode, and for an episode with a file, the identity path (A or B) |
| Unmanaged add | ID of the added item |
| Jellyfin match apply | Old provider IDs |
| Seerr reset | The record |
| Orphans, broken sidecars, empty-folder files | The files themselves |
| Replacement | Recycle-bin path (after a rollback, the `.audit-<run id>` path after the rename in step a), the paths of both files, and the recycle-bin path of each sidecar (after a rollback, its `.audit-<run id>` path after the rename in step a) |
| `upgraded` replacement | Old path, size, quality, a short ffprobe summary, the recycle-bin path (after a rollback, the `.audit-<run id>` path after the rename in step a), and the recycle-bin path of each sidecar (after a rollback, its `.audit-<run id>` path after the rename in step a) |
| `regressed-upgrade` restore | Old path, the `.audit-<run id>` path after the rename in step a, the `.audit-<run id>` path of each sidecar after the rename in step a, the ffprobe of both files, the history record, the regression reason, the release group, and the download ID |
| Block-action append | The release profile or custom format, and its old value: the old term list of a release profile, or the old condition value of a custom format |
| Guard profile create | The ID of the new release profile, and its tag |
| Queue removal | Title, indexer, download ID, reason. Label it a **record**, not undo data. |
| `rule-b` delete | Path, size, and the evidence. Label it a **record**, not undo data. |
| `seed-expired` removal | Torrent, download ID, library path, and the reason. Label it a **record**, not undo data. |
| Standing answers | Each standing answer used |

## Step 6: Make sure that the fixes worked

1. Run `ffprobe` again on each file that you changed. Check every flag and tag that you wrote in Step 5:
   - Exactly one audio track has the `default` flag, and it is the track you selected.
   - At most one subtitle track has the `default` flag.
   - No foreign subtitle has the `forced` flag.
   - Each language tag that you set is present.
2. Start a Jellyfin library scan.
3. Read the Jellyfin match data again for each item you refreshed, renamed, or moved. Count the episodes that still have no provider IDs. The number must be zero, or you must report each one.
4. Read the Sonarr and Radarr queues again. Each item that you removed is gone. Each item that you imported has a file. Each item that needed a new search has a search or a grab in the history.
5. The Seerr `jellyfin-full-scan` job runs in the background. Wait for the job to finish. Then compare Seerr with Jellyfin again. The count of stale IDs and missing items must be zero, or you must report each one.
6. After a series fix, make sure that Jellyfin shows one series item with the Sonarr TVDB and TMDB IDs, and that Seerr shows the series as "available" with a Sonarr link.
7. After a cleanup, make sure that each deleted folder is gone, that no new folder other than library content is on the media share, and that each removed Sonarr or Radarr item no longer shows in Seerr as "available". Then give the disk space that the cleanup made free.
8. After the Bazarr search is complete, list each file that still has no English subtitle. Put it under "Left as is", with what you tried.
9. After a remux, check the streams, the flags, and the duration (within 1 s). Make sure that the MP4 is gone and that no temp file is left.
10. After an "only copy" delete, make sure that (a) the replacement passed, (b) a search started, or (c) the `upgraded` file passed. For (d) and (e), make sure that the restored old file is back at its old path and is the file of the item that its record names.
11. After the stack fixes, do each Stack health check again that was a fault, and check again each setting that you changed. A stopped dependent starts only through "Start a Gluetun dependent safely" in "Stack fixes". Report the outcome of each call: "started", "stopped again", or "not started". If a recheck finds a Leak while a dependent runs, the standing stop rule applies.
12. After the early write, do the checks of the rows that read a stopped dependent (qBittorrent or SABnzbd) again when that dependent runs again. Cannot evaluate stays only if the dependent does not come back.
13. After a "Regressed upgrade" fix, make sure that each restored file is the episode file or movie file of the item that its history record names. It passes the 25% runtime check, and it has the tracks that the new file did not have. Its file owner and mode match the other files in its folder. The item is still monitored, or it is under "Needs your decision".

Do not report a fix as done until this step passes. If a check fails, try one more time. If it fails again, report the item with both results.

## Step 7: Report

If they apply, these lines come first, in this order:

1. A dependent (qBittorrent or SABnzbd) is still stopped by the audit, and why. If the restart policy of the container is not `no` or `unless-stopped`, say that a `docker stop` can last only until Docker or the host restarts.
2. A call of "Start a Gluetun dependent safely" ended in a failed start (its step e): the state of the dependent, and that the watchdog can bring it up outside the audit.
3. A check of "Tunnel or route fault" is still a fault at the end of the run: what the watchdog log and state files show, and when its next attempt is due.
4. The leak check gave cannot evaluate, and why.

For `wan_ip` and each exit IP, the report gives only the family result, under the IP rule in Step 1. It never prints an IP or a part of one.

Then give the result in one sentence. Then give four short lists:

- **Stack health:** one line per check, with its result: pass, fault and the action, or cannot evaluate and the reason. Cannot evaluate is never counted as a pass. Give the count of monitored, released items with no file. If Step 3 read a watchdog log, give each restart, recreate, or paused run that it shows since the last audit, and the age of any pause file that exists now. Also give each alert that the watchdog logged about a stale pause file since the last audit. Give the exit location. If memory records the server filter and the location is outside it, this is a new class, asked once. With no filter, it is cannot evaluate, with no question. When the list was not empty and every listed endpoint was down, in this audit and in the last one, give one item under "Needs your decision". The audit never probes outside the tunnel, so the evidence cannot tell a provider outage from a blocked VPN exit. Recommend a region change, which stays a hard limit.
- **Fixed:** each item, the fault, and the change.
- **Needs your decision:** the hard-limit items, and the items that the routing rule sends there: class (c) the first time, class (d), and class (a) after its 3-run escalation. Account failures go first. Give each item the fault, the fix you recommend, and what it changes. The target is 0 to 3 items. It is not a cap: never drop or downgrade a hard-limit item to meet it.
- **Left as is:** each low-impact fault, and the reason.
  - One line: `Deferred: <count>, by reason code`.

For each renamed, moved, or upgraded item, say that its played status can reset. List each standing answer that the run used, and how to revoke it.

If Infuse reads the library over SMB, it keeps its own metadata. If it shows wrong episode data after a numbering fix, tell the user to fix the match in Infuse. If Infuse uses a Jellyfin share, the fix is the Jellyfin match.

Record in memory and in the vault runbook: the date of this audit (it sets the next default scope), the deferred files, and each class (a) item ID with its reason code, each answer of the user under the standing-answer rules, each answer that becomes a recorded value, the restart count of each container, new facts about the setup, and any new pitfall.

Also record in memory and in the vault runbook: the class of each probed endpoint, and whether the list was not empty and every listed endpoint was down. Record the host clock time of the Step 3 `mode=warnings` read (`date +%s` on the host) in the run folder, never the Mac clock.

## Known pitfalls

- Jellyfin item IDs come from the file path. A rename gives the item a new ID, resets watch progress, and breaks the links in Seerr. Run the Seerr sync job after renames.
- Some Jellyfin API responses start with a UTF-8 byte order mark after a restart. Remove it before you parse the JSON.
- A Jellyfin plugin install takes effect only after a container restart.
- Multi-audio WEB-DLs pass the Sonarr and Radarr language checks because English is present, but a foreign track can have the `default` flag. Infuse then plays the foreign track.
- A hardlinked file, or a file that a torrent still seeds, shares its data with qBittorrent. A header edit changes the torrent data, and a qBittorrent recheck downloads those pieces again and undoes the edit.
- Over SSH, `pkill -f <name>` and `ps | grep <name>` can match and stop your own SSH shell, because its command line contains the name.
- A series folder that the user renamed by hand keeps its old path in Sonarr. Sonarr then reports the series as missing and can download it again. Change the path in Sonarr, not only on disk.
- Clone groups that copy the name of a known movie release group publish fake files with ads in the folder. They show in Radarr as "Unable to determine if file is a sample".
- A per-track Matroska `LANGUAGE` tag overrides the track header's language in ffprobe, and so in Jellyfin. A stale `LANGUAGE=und` reads as untagged, and `--set language` alone does not fix it. Confirm with `mkvmerge -J`, then remove that track's tags with `mkvpropedit --tags track:N:` (same selector rule). This also removes that track's statistics tags (`BPS`, `DURATION`); write them back with `mkvpropedit --add-track-statistics-tags`, which reads the whole file and is slow on large files. The seeding guard applies.
- A release can use episode numbering that is not in TVDB order. Sonarr then maps the file to a different episode from the one in the name.
- A season pack that Sonarr grabbed for one episode stays import-blocked for its other files.
- The MP4 muxer turns on the default flag of the first track of each type.
- In an MP4 to MKV remux, `mkvmerge` can turn on the default flag on more than one track and drop the hearing-impaired flag. It keeps the languages. Set the flags explicitly, and compare them after the remux.
- A container can write a file as root. Then the apps cannot rename or move that file.
- A packet count reads the whole file. On a large file it takes minutes, so count packets only for files with an uncertain track.
- `/UserItems/Resume` hides the libraries that a user excludes from Continue Watching. Use `/Items` with `Filters=IsResumable` for the resume read.
- Gluetun can show "healthy" in Docker when the tunnel is down. Use the VPN tunnel check.
- A connect timeout shows in `mode=warnings` or `serverwarning`, not in `servererror`. SABnzbd keeps old warnings until a restart.
- The public-IP answer of the Gluetun control server holds the IP, a host name, and coordinates.
- A dependent (qBittorrent or SABnzbd) that is attached to a Gluetun container that no longer exists is offline. That is not a leak. The watchdog reattaches a running one, and the audit reports it.
- "Indexer unavailable due to failures" hides the cause. A local query cap gives the same message as an outage. Read the Prowlarr log for the cause.
- `docker restart` does not apply a change in the compose file or the `.env` file. Recreate the container to apply it.
- A series guard release profile that matches only `Title (Year)` misses release names with the year after the episode number, or with dots (`Title.S01E02.Year...`). Test each new term against real release names before you save it.
- In Sonarr and Radarr, a release matches a custom format only when it matches at least one condition of each condition type. A saved edit to one condition does not prove a block. Confirm it with the parse API.
