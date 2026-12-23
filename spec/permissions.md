# Permissions (API 1.3)

A plugin lists what it needs in `manifest.json` → `permissions`. At install, Rig shows each one in plain words on the
**permission sheet** and grants nothing more. Every check runs in Rig (in Swift for files, network, sizes and rates;
in Rig's remote layer for actions), never inside the plugin.

`permissions` may be `{}`. A content pack's must be `{}`: it has no code.

## Approvals

- **Every install lands disabled.** Approving the sheet enables the plugin; it doesn't start it (api.md §6).
- **An approval is for exactly the permissions the sheet showed**, no more.
- **Updates.** An update that asks for nothing new installs quietly, and the approval **shrinks** to what the new
  version asks for: a later version that asks again for something dropped shows the sheet for it. An update that asks
  for more shows a sheet of **only the new permissions** (a raised quota is new; a lowered one isn't). An update that
  changes `kind` shows the full sheet. A quiet update of a plugin that was running starts the new version.
- **`read` entries compare by position.** An entry is new if anything in it (`pick`, `label`, `types`) differs from
  the approved entry at the same index, so a reorder shows the sheet again.
- **Disable** stops the plugin and keeps its approval: Enable again needs no sheet. **Remove** deletes the plugin's
  code, storage, settings and Keychain items, and drops the approval; content it installed stays.
- **No single-permission revoke.** In API 1.0 the user can't take back one permission and keep the rest: Disable or
  Remove. A `read` pick is the one exception: Rig can forget one pick, or all of a plugin's picks, and a running
  importer is then stopped with reason `revoked`.

## Importers

### `read`

```json
"read": [{ "pick": "file", "label": "Sample library installer", "types": [".pkg"] },
         { "pick": "folder", "label": "Or an extracted library", "types": [".exs", ".caf", ".wav"] }]
```

- One entry per thing the user is asked to pick before a run. `pick` is `file` or `folder`; `label` is the prompt;
  `types` lists the file extensions offered (for a folder: the extensions you'll read inside it).
- The plugin never sees a path. It gets a **handle** per picked item (`welcome.grants.read`, `{h, label}`), and handles
  for what's inside a folder through `fs.list`.
- **Each pick is bound to its entry's index.** Rig keeps one pick per `read` entry, bound to that index and to the
  entry's `pick`, `label` and `types`. A new version that changes the entry at that index in any way, or reorders
  entries, voids the pick, and the user picks again. `welcome.grants.read` lists the picks in index order and leaves
  out an entry with no usable pick.
- **What a pick shows.** A folder pick lists folders and the files whose extension is in `types` (compared without
  case), and nothing else; a file pick is that one file.
- **Hidden items are never shown.** A name starting with `.`, or a file or folder with the macOS hidden flag, is never
  listed or opened, at any depth.
- **Links.** A symlink is listed only when its target is inside the picked folder and not hidden. A hard link is an
  ordinary file to macOS and is accepted, even when the same file also has a name outside the pick.
- A handle from another plugin or another run, or a path where a handle goes, answers `scope`.
- Methods: `fs.list`, `fs.stat`, `fs.open`; `convert` with a handle as `src`.

### `write`

```json
"write": ["samples", "pads"]
```

- Any of `samples` (My Samples), `pads` (My Pads), `patches` (patch packs).
- The plugin writes only into a **staging folder** Rig makes for each `importer.import` call. `out.commit` checks
  one item and installs it into the user's folder; nothing is installed until then.
- **Atomic per item.** An item is installed whole or not at all. Items committed earlier in a run stay installed even
  if the run later aborts (over the quota, the file count or the disk floor).
- **Never over anything.** Rig never replaces a folder or an instrument. A slug already in the destination (in any
  case), for `samples` and `patches` a slug in another My Samples folder, or for `samples` an instrument id My
  Samples already has, answers `failed` with a message starting `exists`.
- **Destinations.** `samples` and `patches` go to My Samples' first folder, `~/Music/Worship Rig/Samples`; `pads` go
  to `~/Music/Worship Rig/Pads`.
- **What a commit may install** is fixed per kind (below). Any other file in the item, an executable or script type
  under any name, or a symlink makes the commit answer `invalid`. (Staging paths can't hold a dot name: `out.write`
  answers `scope`.) Installed files are written with mode 0644 (never executable), and Rig sets
  `com.apple.quarantine` on each one, as a browser does for a download.
- **A refused item is quarantined, not deleted.** It moves to
  `<plugins>/<id>/.import-quarantine/<time>-<slug>-<random>/` with a `reason.json` that says why, so the plugin's
  author or the user can see what went wrong. Rig keeps the newest 8, within 256 MB, per plugin. Nothing there is
  ever loaded.

  | Kind | Installed | Commit checks |
  |---|---|---|
  | `samples` | `manifest.json` (Rig writes it from the `manifest` argument, replacing any staged file of that name) and the audio files it names | Every named file exists, has one of the extensions `.mp3 .wav .m4a .aac .caf .aif .aiff .flac .ogg .oga .opus .webm` (the ones My Samples scans) and is a conversion output or a file that parses as that type. Files the manifest doesn't name are refused. The manifest's keys are limited (below) |
  | `pads` | audio files only | Extensions `.mp3 .wav .m4a .ogg .flac .aiff .aif` (the ones My Pads scans), at most 4 folders deep, at most 2000 files; each parses as its type |
  | `patches` | `songs/*.json`, and an optional `pack.json` | Each song file is a song export (an object) or a list of 1–100 of them, ≤ 1 MiB; ≤ 200 files and ≤ 8 MiB in all. `pack.json`, if present, is at most 64 KiB and is `{"mode"?: "auto" \| "bank", "name"?: string}`, `name` display text of 1–200 characters. Nothing else |

  For every kind, Rig's own scanner (My Samples, My Pads or patch packs) must read the whole item as it will be
  installed, and macOS's audio framework must open each audio file it can read.

  **The `samples` manifest** holds only what My Samples reads, and Rig refuses any other key (`invalid`):

  - the top level is `{"instruments": [...]}` only, at most 1 MiB, with 1–256 instruments naming at most 2000 files;
  - an instrument's keys are `id`, `name`, `category`, `group`, `ext`, `format`, `dir`, `notes`, `layers`, `release`,
    `gainTrim`, `undampedFrom`, `maxSec`, `maxMonoLossDb`, `widthDefault`, `license` and `attribution`;
  - `id` is `[A-Za-z0-9][A-Za-z0-9._-]{0,127}`; `notes` is 1–128 entries, each a note name or a number 0–127;
  - `layers` is 1–32 layers, each with only `vel`, `velocity`, `dir`, `files`, `notes` and `ext`;
  - every path it names (`dir`, each file) is a staging path inside the item.

  Extensions compare case-insensitively. Nothing executable is ever installed: no `.app`, `.command`, `.terminal`,
  `.tool`, `.sh`, `.pkg`, `.dmg`, `.webloc`, `.inetloc`, `.html`, `.js` or similar, under any kind, because no kind's
  list has one.
- Every kind listed in `importer.outputs` must be here.
- Methods: `out.begin`, `out.write`, `out.mkdir`, `out.commit`, `out.abort`.

### `convert`

```json
"convert": true
```

- Rig converts audio for the plugin (AAC or WAV, 44.1 or 48 kHz). Output goes to staging only, so it needs `write`.
- Methods: `convert`, `convert.cancel`.

### `quotaGB`

```json
"quotaGB": 40
```

- The most bytes **one run** (from `welcome` to stop) may write to staging, more than 0 and at most 60. Default 2.
  Needs `write`. One quota covers every kind the plugin writes. A conversion reserves its output's size before it
  starts (api.md §9.3).
- Whatever the quota, Rig keeps 25 GB of the disk free, and a run writes at most 2000 files (folders and conversions
  count). Over any of them: `too-large`, and the run aborts. Rig sends `importer.cancel`, stops conversions and
  empties staging; items already committed stay installed.

## Integrations (draft, Rig 2.1)

### `read`

```json
"read": ["song", "setlist", "snapshot", "library.index"]
```

- Topics: `song`, `setlist`, `snapshot`, `transport`, `lock`, `library.index`, `library.charts`.
- `library.index` holds only names, ids, keys and tempo.
- Methods: `rig.get`, `rig.subscribe` (then `state.<topic>` events).

### `actions`

```json
"actions": ["cueSong", "go", "scenes.go", "transposeBy"]
```

- Names from the list below, and only those. Rig checks each name at install (and `rigp validate` does too) and
  refuses any other.
- A plugin is capped at what a trusted phone can do, and usually far less: only the names it lists. Each plugin has a
  "Can control Rig" switch, and the Mac shows "Changed by <plugin>" when a plugin acts.
- **Rig stamps the source.** Rig marks every action a plugin takes as `by: "plugin:<id>"` from the channel it arrived
  on. A `by`, `tier`, `source` or similar field inside a plugin's message is ignored, so a plugin can't pass itself off
  as the Mac, a phone or another plugin.
- **Perform Lock.** Under Perform Lock, the actions a plugin declared keep working, as does Pause all; anything the
  lock blocks for a phone is blocked for a plugin too (`locked`).
- Methods: `rig.act`.

**The grantable actions.** These are the trusted phone remote's actions (`app/js/shared/remote-ops.js` ACTIONS, at
Worship Rig commit d676283f), less those that edit the library or a song, write to disk or restart audio, and less
every Mac-only name:

<!-- grantable-actions -->
- Songs and cues: `prevSong`, `nextSong`, `selectSong`, `cueSong`, `clearCue`, `go`, `cueNext`, `cuePrev`
- Snapshots and scenes: `prevSnapshot`, `nextSnapshot`, `scenes.go`, `scenes.next`, `scenes.prev`
- Sound: `panic`, `droneOn`, `droneOff`, `fadeOutAll`, `swell`
- Key: `transposeUp`, `transposeDown`, `transposeBy`
- Click: `toggleClick`, `startClick`, `stopClick`
<!-- /grantable-actions -->

Left out on purpose:

| Names | Why |
|---|---|
| `addFromBank`, `tryBankSong`, `keepTrial`, `backFromTrial` | They edit the library |
| `scenes.save`, `scenes.remove`, `scenes.adjust`, `scenes.take`, `revert` | They edit a song (`revert` is Perform's Revert) |
| `record` | It writes to disk |
| `restartAudio` | It restarts the audio engine |
| HELPERS, MAC_ONLY_HELPERS, MAC_ONLY_SHELL (e.g. `importJSON`, `setMidiLearn`, `trashUserSamples`) | Only the person at the Mac may do them; they are never grantable |

The list is the schemas' `actionName` enum. Adding a name is a minor API bump and a review decision (PL7).

### `net`

```json
"net": [{ "proto": "ws", "host": "$setting:host", "port": 5280, "scope": "lan" }]
```

- `proto`: `ws`, `wss`, `http` or `https`. `host`: a host name or IP, or `$setting:<key>` to use the value of one of
  your `lan-host` or `text` settings. `port`: 1–65535. `scope`: `lan` or `internet`.
- All traffic goes through Rig's broker (no cookies; a redirect to another host is refused). A `lan` address must be
  private (10/8, 172.16/12, 192.168/16), link-local (169.254/16, fe80::/10) or ULA (fc00::/7), and is checked again
  after DNS. An `internet` address must be none of those.
- **Never a target, under either scope:** the unspecified address (`0.0.0.0`, `::`) and IPv4-mapped IPv6 forms
  (`::ffff:…`). `rigp validate` refuses a literal host that breaks these rules, and a literal loopback host
  (`localhost`, 127/8, `::1`); a `$setting:` host is checked when it is used.
- **This Mac (Rig 2.1).** Loopback (127/8, `::1`) and any address of the Mac itself are reachable only through a
  `lan` entry, and only on the port that entry declares (the number in the manifest; never a setting). Rig's own
  ports are refused even when declared: 8437–8459 (its phone remote and page servers) and any port Rig is listening
  on at that moment. Rig checks the resolved addresses against the Mac's own interfaces on every connect, so a
  companion app on the same Mac works (SetFlow on port 5280) and Rig's own servers stay out of reach. Anything else
  to this Mac is refused: "the host is this Mac (never a target)". Let the user type `127.0.0.1` (or the Mac's LAN
  address) in a `lan-host` setting; a `localhost` setting value is refused. Rig 2.0 refused this Mac always.
- Methods: `net.ws.open`, `net.ws.send`, `net.ws.close`, `net.http`.

### `exports`

```json
"exports": [{ "name": "next", "label": "SetFlow: Next" }]
```

- Actions the user can bind to a pedal or MIDI Learn. Rig calls `action.invoke {name}` when one fires.

### `play`

```json
"play": true
```

- API 1.1, Rig 2.2, integrations only (the manifest must say `"api": "1.1"`). Plays notes on the user's own
  instruments through Rig's engine: the plugin decides which notes and when, Rig makes the sound. It never changes a
  sound, a fader, a song or a setting.
- Rig enforces every cap (api.md §9.5): 1–64 events a call, at most 10 s ahead, notes 21–108, velocity at most 96,
  0.05–60 s long, 12 note-ons a second, 16 notes at once, 256 waiting. From API 1.3 (Rig 2.4) a note may bring its own
  fade-in, 0–8 s, and the plugin may move the level of its own notes (never the player's); neither needs a new
  permission.
- It stops, and every note it started is released, when the player plays a note, on PANIC, Pause all plugins, the
  plugin's Stop, Disable, Remove, update, revocation or crash, an audio restart, and a reload of Rig's window. A song
  switch releases its notes. The user may turn on **"Keep playing quietly while I play"** for one plugin in Settings ›
  Plugins: then the player's notes don't stop it, and notes that start while the player plays are played quietly
  (velocity 40 at most). PANIC and Pause all plugins always stop it.
- From API 1.4 (Rig 2.5) it may also say where its notes sit round the listener (api.md §9.11), as `sounds` may for its
  recordings. Nothing is asked again for that: it moves only what the plugin plays, and only while the user has Surround on.
  The user's Surround setting changes only by their own hand (`surround.set` just after their input, else `refused`).

### `setlist`

```json
"setlist": true
```

- API 1.1, Rig 2.2, integrations only (the manifest must say `"api": "1.1"`). Builds setlists from songs already in
  the user's library and sets those songs' keys (api.md §9.7). It never adds, deletes or renames songs, never changes
  a song's sounds, snapshots or notes, and never touches a setlist the user made. A key it sets is the song's own key,
  as Perform's transpose sets it. Every build can be undone (Rig's toast, or `setlist.undo`).

### `window`

```json
"window": true
```

- API 1.2, Rig 2.3, integrations only (the manifest must say `"api": "1.2"`, and should say `"minRig": "2.3.0"`). Needs a
  `window` block beside `permissions`: `"window": { "entry": "window.html", "title": "Light show", "width": 720,
  "height": 460 }`. Rig refuses the block without the permission, and the permission without the block.
- One window with a page of the plugin's own, in the Mac app (api.md §9.8). The page has the main page's sandbox and no
  Rig API: it can only exchange JSON with the plugin's own main page. It is silent, reaches no network, opens nothing,
  and can't drag anything out or read the clipboard.
- **Only the user opens it**, with Rig's Open window button, or `window.open` within 2 s of their input on the plugin's
  panel. The title bar says "*Name* (plugin)", so it can't pass for Rig's own window, and it never floats above it. Esc in
  it is PANIC.

### `sounds`

```json
"sounds": true
```

- API 1.2, Rig 2.3, integrations only (the manifest must say `"api": "1.2"`, and should say `"minRig": "2.3.0"`). The
  package's own recordings go in a `sounds` list beside `permissions`; without one, the plugin plays only what the user adds.
- Rig plays them, never the page: the plugin names a sound and its level, and gets ids, labels, lengths and sizes. It never
  gets the audio data, a path, or anything about files the user didn't pick for it.
- **The user's files come only through Rig's own file picker**, opened by the user in Settings › Plugins, or by
  `sounds.import` within 2 s of their input on the plugin's panel or window. Rig copies what they pick (up to 1 GiB a plugin)
  and shows and removes the copies on the plugin's page in Settings.
- They stop when the player plays (or go on at half level, if the user turned on "Keep playing quietly while I play"), and
  always on PANIC, at the end of a Fade out, and with the plugin's run. At most 6 at once, under a ceiling of −6 dBFS.

### `keys`

```json
"keys": true
```

- API 1.7, Rig 2.9, integrations only (the manifest must say `"api": "1.7"` and `"minRig": "2.9.0"`). Hears the notes the player plays, about a second
  late, while it listens (api.md §9.13). Not together with `net`. Rig shows "Hears your notes" in Settings › Plugins as long as it does.

### `songs`

```json
"songs": true
```

- API 1.4, Rig 2.5, integrations only (the manifest must say `"api": "1.4"` and `"minRig": "2.5.0"`). Makes songs of its own
  in the user's library from a description, reads them back and removes them (api.md §9.10). At most 64.
- It never sees, changes or removes a song it didn't make, a setlist, a snapshot or a setting, and never selects a song. A
  song of its own that the user has changed stays as it is, unless the user has just asked for the plugin's version again.
- What it sends can't name a file, a folder or an address; Rig builds the song itself from the fields it knows.
- It also sees which instruments the user has, their own samples included: names, kinds and the library or folder each
  came from. Never a path, never the audio. That is the sheet's second line.
- Sampled sounds that come with the plugin (the manifest's `soundPack`, api.md §9.12) need no permission: they are files the
  user agrees to on the sheet, and the plugin sees only their state.
- The songs say which plugin made them, are listed on its page in Settings with **Remove**, and stay when the plugin goes.

## Both code kinds

### `notify`

```json
"notify": true
```

- Toasts in Rig through `ui.notify`, at most one per 10 s (a bucket of 1, refilled at 0.1 a second; the SDK refuses
  an extra one locally with `rate-limited`).

### `panel`

```json
"panel": true
```

- API 1.1, Rig 2.2, importers and integrations (the manifest must say `"api": "1.1"`, and should say
  `"minRig": "2.2.0"`). Needs a `panel` block beside `permissions`, `"panel": { "title": "Ambient" }`: `title` is the
  tab's label, 1–12 characters of display text. A content pack runs no code, so it can't ask. Rig refuses a `panel`
  block without the permission, and the permission without a block.
- Adds a tab to Perform's sidebar, in the Mac app. The plugin describes its controls (headings, text, buttons,
  toggles, choices, sliders, rows and a status line; at most 48) with `panel.set` and `panel.update`, and Rig draws
  them with its own components and sends the user's input back as `panel.input` (api.md §9.6). A plugin never draws
  in Rig's window, can't open overlays or popovers, and can't cover PANIC. The tab names the plugin, so the panel
  can't pass for Rig's own.
- Also lets the plugin write its own settings with `settings.set` (api.md §9.6), so the panel and the Settings ›
  Plugins form show the same values. Only keys the manifest declares, each checked like the Settings form checks it.
  Never a field a `net` entry names or a `lan-host` field (that would move the plugin's network grant), and never a
  `secret` field (a secret is typed by the user, in Settings).
- Rates: `panel.set` 2 a second, burst 4; `panel.update` 20 a second, burst 40; `settings.set` 4 a second, burst 8.
  Under Perform Lock, panel controls need the same hold as Rig's other sidebar controls.

## The permission sheet

Rig words each grant plainly, with its numbers. These are the words (Rig 2.0, `permissionLines` in Worship Rig's
`app/js/shared/plugin-sheet.js`); plugin text in them (labels, types, hosts) is cleaned as display text first.

| Permission | Line on the sheet |
|---|---|
| `read`, a file | Read a file you pick: “*label*” (*types*) |
| `read`, a folder | Read a folder you pick: “*label*” (*types* files inside) |
| `write: samples` | Add instruments to My Samples (up to *N* GB) |
| `write: pads` | Add pads to My Pads (up to *N* GB) |
| `write: patches` | Add song packs to My Samples (patch packs) (up to *N* GB) |
| `write`, more than one kind | each kind's line ends (up to *N* GB a run, in all) instead |
| `quotaGB`, raised by an update | Write up to *N* GB a run |
| `convert` | Convert audio to AAC or WAV for what it adds |
| `read`, a topic | See the current song · See the set list · See which snapshot is playing · See the click and the tempo · See whether Perform Lock is on · See your library’s song names, keys and tempos · See your songs’ charts |
| `actions` | Control Rig: *what it does*, one line per action (for example “Control Rig: Cue a song”) |
| `net` | Connect to *host*, port *N*, on your local network (or: on the internet) |
| `net`, a `$setting:` host | Connect to the address in its “*Label*” setting (by default *host*), port *N*, … ; with no default: (none until you type one) |
| `net`, a `lan` entry (Rig 2.1) | Connect to this Mac on port *N* (one line per port; none for Rig's own ports 8437–8459) |
| `exports` | Add “*label*” to MIDI Learn and pedals; more than one, from Rig 2.8: Add *N* controls to MIDI Learn and pedals, with their labels behind **Show** |
| `panel` (Rig 2.2) | Add a tab to Perform's sidebar |
| `window` (Rig 2.3) | Open its own window |
| `sounds` (Rig 2.3) | Play its own sounds, and sounds you add to it |
| `notify` | Show short messages in Rig (at most one every 10 seconds) |
| `play` (Rig 2.2) | Play notes on your instruments (stops when you play or press Panic) |
| `keys` (Rig 2.9) | Hear the notes you play, while it listens (not the sound; it can’t go online) |
| `setlist` (Rig 2.2) | Build setlists from your library and set those songs' keys (never deletes songs or changes their sounds) |
| `songs` (Rig 2.5) | Add its own songs to your library (never changes yours); and, on a line of its own, See which instruments you have |
| none | Nothing: it asks for no permissions. |
| unsigned, Rig 2.0 – 2.1.0 (developer switch only) | Not signed: nobody has reviewed this plugin. |
| added from a folder (Rig 2.1.1) | Added from a folder: not checked by Worship Rig. Only add plugins you trust. |

*N* is the quota (default 2). An update's sheet shows only the new lines (see Approvals).

## Never grantable

No permission exists for these, so no plugin can have them:

- editing the library, songs, setlists or settings (no library edits in API 1.0; a reviewed `library.import` may come
  later, with a dry run the user confirms), including the remote actions that do so (see `actions` above);
- installing anything executable, or any file a commit's kind doesn't list (see `write` above);
- reaching loopback or the Mac's own addresses over `net`, except on a `lan` entry's declared port that isn't one of
  Rig's own (see `net`);
- anything only the person at the Mac may do (Mac-only helpers, the Mac's own settings, importing a library backup);
- listening sockets, or starting processes;
- Rig's main window, its page or its stored data;
- any path outside a granted handle;
- remote pairing, devices, tokens and trust: a plugin can't pair, approve or remove a phone, see tokens, change
  Settings › Remote or approve anything.
