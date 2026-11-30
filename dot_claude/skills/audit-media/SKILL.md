---
name: audit-media
description: "Audit the home media library and its downloads, and fix what is wrong with few questions: stuck, fake, or wrong downloads in Sonarr, Radarr, qBittorrent, and SABnzbd, and library files that do not work well in Infuse, Jellyfin, or Seerr (file and folder names, audio and subtitle languages, default-track flags, subtitle files, metadata matches, Seerr sync, Bazarr gaps). It fixes each fault that has one clear answer and asks only for the decisions that belong to the user. Use when the user runs /audit-media, says they downloaded new media, or asks to make sure that the library works in Jellyfin, Infuse, or Seerr. Also cleans up series folders and matches, and finds leftovers of deleted media. Args: none (new media since the last audit), 'all' (whole library), 'series', 'leftovers', or a title or path."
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
| qBittorrent | Download client | Torrent states. Remove fake torrents and their files (through the Sonarr or Radarr queue). |
| SABnzbd | Usenet download client | Job states in the queue and history, and the health of the usenet servers. Fake jobs are removed through the Sonarr or Radarr queue. |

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
   - English audio for a title in a different language is wanted. It is a grab-time preference only. It never replaces a file that has the required audio and subtitles, and the skill never gives up a required track to get it.
   - **Wrong language** means: a file or release has no audio track in the original language, under the evidence rules in the track policy.
3. **No clutter.** See "Undo data" in Step 5.

A recorded preference in memory or the notes wins over this text.

## When to act and when to ask

Act with no question when all three of these conditions are true:

1. Evidence proves the fault. A probe, an event count, a text sample, an API record, or a log line is evidence. A name or a guess is not.
2. The target state, or a recorded preference, gives one answer.
3. The change is recoverable: undo data is recorded, and no user state is lost.
   - "The stack can download it again" does not make a change recoverable.
   - A config value that you write back is recoverable only when memory or the vault records the target value.

**Resume points.** Rename, move, or remux an item only when no Jellyfin user has a resume point on it and no current session plays it.

- A failed read counts as a resume point.
- If Infuse reads the library over SMB, put each rename, move, and remux under "Needs your decision". A standing answer that accepts the loss of Infuse progress removes this stop.
- The report says that the played status of a renamed or moved item can reset.

**Standing answers.** Record a standing answer only when the words of the user name the class of fault. Never infer one from approvals of single items. Each entry holds the date, the class, and the exact words of the user. A standing answer for a hard-limit item covers that one item only. The report lists each standing answer that the run used, and how to revoke it.

**The only question before the report** is the Step 1 question about missing setup facts. If a condition fails, do all other work first. Then put the item under "Needs your decision".

### The deletes this skill can do

| Tag | Delete | Ruled by |
|---|---|---|
| `replaced` | Old file of an item whose replacement was imported through Sonarr or Radarr (goes to the recycle bin) | "The only copy" (a) |
| `rule-b` | Library video proven fake, corrupt, not the title, or broken | "The only copy" (b) |
| `queue-removal` | Queue removal with client data, only in the cases in "Queue fixes" | "Queue fixes" |
| `not-wanted` | "Not an upgrade" or "already imported" data that nothing seeds | "Queue fixes": Not wanted |
| `download-leftover` | Download leftover older than 24 h, outside the incomplete folder | "Library fixes": Leftovers |
| `empty-folder` | Empty media folder | "Library fixes": Leftovers |
| `mp4-original` | MP4 original after the remux checks pass | "Library fixes": MP4 that needs a flag or tag change |
| `remux-temp` | Temp file left by a failed remux, deleted in the same run | "Library fixes": MP4 that needs a flag or tag change |
| `failed-replacement` | A failed better-release replacement, deleted through Sonarr or Radarr into the recycle bin | "Library fixes": No audio in the original language |
| `housekeeping` | Dated helper copies, and run folders past the newest 5 | "Housekeeping" |

These deletes are allowed because the owner approved each one by name. Any other delete goes under "Needs your decision".

Step 5 lists the fix classes. Apply the three conditions to a fault that Step 5 does not list.

### Hard limits

Do these only after the user answers, and put each one under "Needs your decision" with the fix that you recommend. There are only two exceptions: the two delete cases in "The only copy", and the API-key copy in "Money and credentials". The skill does those without asking, under the conditions in the bullet. An account credential is a user name, password, or token that signs in to an account; an API key here is a key that a stack app made for its own API.

- **The only copy.** Delete a library video only in one of these cases:
  - (a) `replaced`: a replacement for the same item is imported and passed Step 6.
  - (b) `rule-b`: evidence proves that the file is fake, corrupt, not the title, or broken. Do this only on a monitored item, and start a new search in the same run.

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
- **Remove or unmonitor a series or movie** in Sonarr or Radarr. Never offer to remove an item that never had a file. After the user approves, make sure that Seerr no longer shows it as "available".
- **Turn on monitoring** for an item.
- **Restart any container.** Never restart Jellyfin while a session is active.
- **Outside the stack, and host-level changes.** Host-level means the OS, the NAS task scheduler, sysctl, packages, and the Docker engine. Any other change in a compose file is also a decision for the user.
- **A fix that failed two times** in one run. For wrong-language removals, the count runs across the 5 kept run folders.

## Scope

- No argument: audit the files that changed since the last audit. If no earlier audit is on record, use the last 7 days.
- `all`: audit the whole library. Tell the user how many files that is before you start.
- A title or path: audit only that item.
- `series`: audit the layout and matches of every series, even when no file changed. See "Series layout" in Step 4.
- `leftovers`: look for media that was deleted but not fully cleaned up. See "Leftovers from deleted media" in Step 4.

A full `all` run includes the `series` and `leftovers` checks.

## Step 1: Find the setup

1. Read the memory and project notes, and the media-stack runbook in the notes vault of the user, for these facts:
   - The host that stores the media, and how to reach it.
   - The library root folders, and which Jellyfin library uses each one (movies, shows, anime).
   - How the library path maps between the host, the Jellyfin container, Sonarr, Radarr, qBittorrent, and SABnzbd, so that each command uses the path that exists where it runs.
   - How to reach the API of each app in the stack, and where each API key is.
   - The SABnzbd download folders. They come from memory, or from `get_config` for only the `misc` keys `complete_dir` and `download_dir` (`mode=get_config&section=misc&keyword=complete_dir`, and the same with `keyword=download_dir`), never the whole config: it holds the API keys.
   - How Infuse reaches the library: SMB (its own TMDB metadata) or a Jellyfin share (Jellyfin metadata).
   - The helper scripts and the run folders of earlier audits. Read a run folder that is newer than the last recorded audit for its open items. The scope still starts at the last recorded audit.
   - The recorded preferences: languages, the known-bad release groups, the default quality profile for added folders, the series that need manual episode matching, and each standing answer.
   - The queue cleaner and the remux-on-import tool, if memory records them, and the language allow-list of the remux tool.
   - The open items of the last audit.
2. If a fact is not on record, look for it on the host with read-only commands. If you cannot find it, ask the user one question that covers all the missing facts. Do not guess a host, a credential, or a path.
3. When the audit is complete, record new facts in memory and in the vault runbook, never in this skill.

Use read-only commands until Step 5. SABnzbd API writes are GET calls; a GET is not read-only by itself. Run `ffprobe` from inside the Jellyfin container (`/usr/lib/jellyfin-ffmpeg/ffprobe`). Do not pull a Jellyfin image to get the tool. Read the API keys at run time. Pipe text samples. Write no file before Step 5.

## Step 2: List the files to audit

1. Find the video files in scope (`.mkv`, `.mp4`, `.m4v`, `.avi`, `.ts`, `.m2ts`, `.mov`, `.wmv`). Use the modification time and the change time, because a rename changes only the change time.
2. Skip hidden folders, `@eaDir`, `.trickplay`, and other app folders.
3. Also list the sidecar files (`.srt`, `.ass`, `.vtt`, `.sub`, `.idx`, `.nfo`) in the same folders.
4. Add the deferred files from the last audit.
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
7. Read the qBittorrent torrent list: state, progress, category, save path, `added_on`, `num_complete`, and `last_activity`. Find the torrents that still hold a file in scope. Also read the client health: `dht_nodes` and `connection_status` from `/api/v2/transfer/info`, and the tracker messages (`/api/v2/torrents/trackers`) of at least two stuck torrents (all of them if fewer are stuck). Also read the share-limit preferences `max_seeding_time_enabled` and `max_ratio_enabled`, and the share-limit action.
8. Read SABnzbd with read modes only, and never with a `name=` parameter: with one, each of these modes becomes a write. Read the queue (`mode=queue`: the queue-level `paused`, and each slot's `status`, `percentage`, `cat`, and `labels`; a `cat` of `*` or `None` means no category), the failed history (`mode=history&failed_only=1&limit=50`: each slot's `status`, `fail_message`, `category`, and `completed`; only failures inside the audit's scope window count), the server status (`mode=status&skip_dashboard=1`: keep only each server's `servername`, `serveractive`, and `servererror`; the response also carries the API key, so never print it whole), and the warnings (`mode=warnings`: each warning's `text`).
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
14. Read the Prowlarr indexer status, only to find out if an indexer is at its query cap before a release search.
15. For suspect files only, take the three decode samples of "The only copy" in "Hard limits".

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

Examine each Sonarr and Radarr queue item, each torrent, and each SABnzbd job for these faults:

| Fault | What to look for |
|---|---|
| Import blocked | A Sonarr or Radarr download is complete, and the app does not import it or shows a warning. Read the block reason, the manual-import preview, and the parse result. |
| Not wanted | The block reason says that the file is not an upgrade, or that the item already has this file. |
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

Do the queue fixes first, then the library fixes, then the housekeeping. A tag in backticks, like `replaced`, names the delete in "The deletes this skill can do".

### Queue fixes

All removals go through the Sonarr or Radarr queue, with `skipRedownload=true`. Then the audit starts its own single search. Run searches one at a time, and only for monitored items. Name the Prowlarr indexer that served each removed release in the report.

"Remove and block" means `blocklist=true`, with `removeFromClient` set as follows. Apply the client-fault rule first. Use `removeFromClient=true` for usenet jobs, fakes (no video, an executable, or ads), and incomplete torrents. Use `removeFromClient=false` for every other complete torrent, so that it keeps seeding.

If the recorded seed cleanup does not act on torrents that have no queue row, keep those torrents seeding anyway. Report them one time, with a count, as one policy item. Name the Prowlarr indexer.

- **Import blocked, identity proven.** All of these must be true: the title and year agree, the parse result and the preview agree on one episode for each file, ffprobe shows a real video of normal length, and the file has audio in the original language. For a block reason that questions the identity ("matched by ID", "unexpected considering"), the episode title or the air date in the file name must also agree, for every series. Then use Manual Import by download ID, with explicit IDs. Import only into episodes or movies that have no file. Set `importMode` explicitly: `copy` for torrents, `move` for usenet. With hardlinks on, the imported file has a link count of 2. The seeding guard then defers its edits until the torrent is gone.
- **Import blocked, identity not proven.** If the parse API does not give one episode for the file, map the file by its title, air date, and absolute number against the episodes that have no file. If the mapping finds exactly one episode, and ffprobe shows a real video of normal length with audio in the original language, import the file into that episode with Manual Import, explicit IDs, and the `importMode` above. If the parse API and the mapping both fail, the identity is not proven. A file that maps to an episode that already has a file counts as not proven, unless the block reason is "not an upgrade" or "already imported". Otherwise, remove and block the item (`queue-removal`). Then start a search if the item has no file. If Step 4 counted more than 3 identity failures for a series, make no removals for that series, and put it under "Needs your decision". For a series that memory marks for manual matching, put the unmatched items under "Needs your decision", with no blocklist.
- **Not wanted.** Remove the queue row, and the download data that nothing seeds (`not-wanted`). A complete torrent keeps seeding, as above.
- **Wrong release, wrong language, fake.** Remove and block (`queue-removal`). Then start a search if the item has no file. Wrong language is as defined in "The target state". If the kept run folders show a wrong-language removal for the same item, put the second one under "Needs your decision".
- **Bad release groups.** The known-bad list belongs to the user, and only the user adds a group to it. If one group failed two times in the run folders, for fake, executable, or not-the-title reasons, propose it under "Needs your decision" as an addition to the known-bad list. Cite the two run folders, and recommend a custom format. Wrong-language and identity failures never count toward this.
- **Stalled.** Apply the client-fault rule. If the client is healthy, put the item under "Left as is".
- **Failed SABnzbd job.** If the history shows no new grab or search for the item, start one search. Do this for monitored items only.
- **No owner.** If the identity rule maps the download to an item with no file, use Manual Import. If not, apply the leftover rules in "Library fixes".

### The client-fault rule

A stuck or stalled state does not prove that a release is dead. If `dht_nodes` is 0, `connection_status` is `disconnected`, or at least two stuck torrents share one tracker error, report the client fault and do not remove or blocklist these torrents while it holds. A usenet server connection or login error (a `servererror` in the server status, or a warning `text` that names a server), or a queue-level `paused` of true (a manual, scheduled, or disk-full pause), is a client fault too: report it, and do not remove or blocklist failed SABnzbd jobs while it holds. Marking a grab failed through `/history/failed` blocklists it and starts a re-search, so treat that as a removal.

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

  The old file is the `replaced` delete. If the replacement fails Step 6, delete it through Sonarr or Radarr (`failed-replacement`). Then move the old file back from the recycle bin, and rescan.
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
- **Run folders.** Rotate the run folders to keep the newest 5 (`housekeeping`).

### Undo data

- The run folder is on the host, outside the media share. It holds no key.
- Create nothing under the library roots or the media share except library content.
- Make no config backup by default. The report gives the old value of each setting that you changed.
- Record this data in the run folder for each class of change:

| Class | What to record |
|---|---|
| Flag or tag edit | Before-values |
| Rename or move | Old and new path |
| Manual Import | Download ID, item IDs, mode |
| Unmanaged add | ID of the added item |
| Jellyfin match apply | Old provider IDs |
| Seerr reset | The record |
| Orphans, broken sidecars, empty-folder files | The files themselves |
| Replacement | Recycle-bin path, and the paths of both files |
| Queue removal | Title, indexer, download ID, reason. Label it a **record**, not undo data. |
| `rule-b` delete | Path, size, and the evidence. Label it a **record**, not undo data. |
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
10. After an "only copy" delete, make sure that (a) the replacement passed, or (b) a search started.

Do not report a fix as done until this step passes. If a check fails, try one more time. If it fails again, report the item with both results.

## Step 7: Report

Start with the result in one sentence. Then give three short lists:

- **Fixed:** each item, the fault, and the change.
- **Needs your decision:** the hard-limit items, and the items that fail a condition of the act rule. Give each item the fault, the fix you recommend, and what it changes. The target is 0 to 3 items. It is not a cap: never drop or downgrade a hard-limit item to meet it.
- **Left as is:** each low-impact fault, and the reason.

For each renamed or moved item, say that its played status can reset. List each standing answer that the run used, and how to revoke it.

If Infuse reads the library over SMB, it keeps its own metadata. If it shows wrong episode data after a numbering fix, tell the user to fix the match in Infuse. If Infuse uses a Jellyfin share, the fix is the Jellyfin match.

Record in memory and in the vault runbook: the date of this audit (it sets the next default scope), the deferred files, each answer of the user under the standing-answer rules, new facts about the setup, and any new pitfall.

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
