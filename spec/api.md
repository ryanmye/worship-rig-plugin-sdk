# Worship Rig plugin API 1.7

Status: **1.7**, for Worship Rig 2.9. **1.7 adds the `keys` permission**: a plugin may hear the notes the player plays (§9.13); `away` and
`room` for a plugin's own notes (§9.5); and a sound pack by itself (§9.14). 1.6 (Rig 2.8) lets a plugin bring its own sampled sounds (§9.12), allows 320 sounds and 48 options, and songs that need less memory (§9.10). 1.5 adds `mini` on a panel's items (§9.6). **1.4 lets a plugin say where its notes and sounds sit round the listener** (§9.11):
`play.spots`, `spot` in `play.notes`, `pos` in `sounds.play` / `sounds.set`, and Rig's Surround switch in a panel, **and adds the `songs` permission**: songs of its own in the user's library (§9.10). **1.3** (Rig 2.4)
**added to 1.2's `play` permission** (§9.5): a note's own fade-in, `fade` in
`play.notes`, and `play.level`, the level of your own notes. **1.2** (Rig 2.3) **added two permissions to 1.1:** `window` (an integration may have a window of
its own: §9.8) and `sounds` (an integration may play recordings, its own and ones the user adds: §9.9). **1.1** (Rig 2.2) **added three to 1.0:** `play` (an integration may play notes on
the user's own instruments, within Rig's caps: §9.5), `panel` (an importer or an integration may add a tab to
Perform's sidebar, which Rig draws from the plugin's description: §9.6) and `setlist` (an integration may build
setlists from the user's library and set those songs' keys: §9.7). Everything else is 1.0 unchanged, and a plugin written for 1.0 to
1.3 runs on a 1.4 Rig as before (§14). Importers and content packs are final. Integrations run from Rig 2.1. Licence:
MIT (this file, the schemas and the SDK).

This is the contract between Worship Rig ("Rig", "the host") and a plugin. The machine-readable parts are
[`manifest.schema.json`](manifest.schema.json) and [`messages.schema.json`](messages.schema.json) (JSON Schema
2020-12); [`permissions.md`](permissions.md) covers permissions in more detail. Where this file and a schema disagree,
that's a bug: report it.

Contents: 1 Kinds · 2 Runtime · 3 Package · 4 Manifest · 5 Settings · 6 Lifecycle · 7 Channel · 8 Messages ·
9 Methods · 10 Events · 11 Errors · 12 Rate limits · 13 Permissions · 14 Versioning · 15 Developer switch ·
16 Signing · 17 Names and "official" · 18 Tools · 19 The catalogue

## 1. Kinds

| Kind | What it does | Code | Rig runs it from |
|---|---|---|---|
| `importer` | Reads files the user picks; writes My Samples, My Pads or patch packs through the host | JavaScript | 2.0 |
| `integration` | Follows or controls Rig for an outside app (a set-list app, a stage display) | JavaScript | 2.1 (draft) |
| `content` | A manifest plus folders in Rig's existing sample, patch-pack and pad formats | none | 2.0.x |
| `content` with only a `soundPack` | A sound pack: sampled instruments to download from Settings (§9.14) | none | 2.9 |

Audio plugins (AU, VST3, CLAP) are native code. They are not part of this API.

## 2. Runtime

- **One hidden WebKit view per plugin.** Rig loads your `entry` file as an **ES module** into a blank page at
  `rig-plugin://<id>/`, in a hidden WKWebView. That is a separate WebKit process: if your code crashes or hangs, Rig's
  window and its audio carry on.
- **JSON over a message channel.** Your only way to talk to Rig is the channel in §7: one JSON message at a time. There
  is no socket, no port and no token.
- **No network in Rig 2.0.** The page's Content Security Policy, sent as a header and as a meta tag, is
  `default-src 'self'; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';
  worker-src 'self'`, with no `unsafe-eval`. You can `fetch` only your own files and the stream URLs `fs.open` gives
  you; a worker must be one of your own files. (Integrations get brokered network access through `net.*` in 2.1; it
  never comes from the page itself.)
- **Features that are off.** WebRTC (`RTCPeerConnection`), WebTransport, media capture (`navigator.mediaDevices`,
  screen capture), speech recognition and synthesis, notifications, push, background fetch, link preconnect and
  prefetch, and DNS prefetch. Downloads, new windows, file panels and dialogs are refused. Rig checks at every start
  that `RTCPeerConnection`, `WebTransport`, `navigator.mediaDevices` and `speechSynthesis` are absent, and refuses the
  run if one is there (it fails closed).
- **Don't touch `speechSynthesis`.** On macOS 15 (WebKit 7620–7621) the property can still be there with speech
  off, and WebKit ends a page that reads it; Rig counts that as a crash (§6). Where a WebKit keeps speech on in a
  plugin page, Rig refuses every start with "sandbox: this macOS can't sandbox plugins…".
- **Only your own files.** The page can load only the files in your package (§3), each once for free (§12.1).
  Nothing else on the Mac is reachable, except through handles the user grants (§13).
- **A browser, not Node.** There are no Node APIs (`fs`, `child_process`, `require`). You have what a WebKit page has:
  `fetch`, `TextDecoder`, `DecompressionStream`, `AbortController`, Web Audio. No `eval` or `new Function`. Assume no
  WebAssembly: the policy has no `wasm-unsafe-eval`.
- **Nothing persists in the page.** The view uses a non-persistent data store, so `localStorage` and IndexedDB are
  empty at every start. Use `storage.get` / `storage.set` (§9).
- **Nothing you send reaches the audio thread.** Calls go through the same controller a phone remote uses, and every
  check (files, size, rate, permissions) runs in Rig, never in your page.

## 3. Package

A plugin is a folder:

```text
manifest.json        required (§4)
main.js              your entry, if the kind has code; any other files it imports or fetches
SIGNATURE.json       added by `rigp sign` when a plugin is signed (§16); never write it by hand
```

- Paths are `/`-separated and relative. No symlinks. Every file's path follows the same rule as a manifest path
  (§4.3): ASCII letters, digits, `_`, `-`, `.` and space; no backslash or control character; no segment starting with
  `.` or `~`; segments ≤ 255 characters, the path ≤ 1024. Two paths that differ only in case are refused (APFS would
  merge them). `~` is reserved because `rig-plugin://<id>/~f/…` is where `fs.open` streams live.
- **Dot files are skipped; `__MACOSX` is refused.** A folder install (Add a plugin from a folder or Update from folder; in 2.0 – 2.1.0 Install from folder… or Reload) copies your files
  and skips every dot file and dot folder (`.DS_Store`, `.git`). It refuses the whole install for a symlink, a
  device, FIFO or socket, a `__MACOSX` folder, two names that differ only in case, or a path that breaks the rule
  above. `rigp validate` warns about dot files and `rigp pack` leaves them out of the zip, so what you test is what
  Rig installs. A signed plugin is different: it lists every file in `SIGNATURE.json`, and a dot file beside it is
  refused (§16), by Rig and by `rigp verify` (and so by `validate` and `pack` on a signed folder).
- **Bundle the SDK.** Copy `sdk/js/rig-plugin.js` into your folder and `import` it; Rig serves only your files.
- A plugin is distributed as a zip of that folder, with `manifest.json` at the top level (`rigp pack`, §18).
- Rig installs it under `~/Library/Application Support/Worship Rig Native/Plugins/<id>/<version>/` (mode 0700),
  with an `installed.json` of `{id, version, files: {path: sha256}, installedAt, signed}`. It serves a file only while
  its hash still matches that list, and never through a link.
- **Every install lands disabled.** Only the permission sheet (§13) enables a plugin; see §6 for what Enable does.
- Your settings and storage live beside it and survive updates. **Remove** deletes the code, your storage, your
  settings and your Keychain items; **content it installed stays**, because it belongs to the user.

## 4. Manifest

`manifest.json` is one JSON object, at most 64 KiB (192 KiB from API 1.6). Unknown fields are refused, so a typo can't pass silently.

### 4.1 Fields

| Field | Required | Meaning |
|---|---|---|
| `api` | yes | The API version you wrote for, `MAJOR.MINOR`, e.g. `"1.0"` |
| `id` | yes | Reverse-DNS, 3–64 characters of `a-z 0-9 . -`, at least two labels, e.g. `com.example.pads`. Fixed once published. `com.ryanmye.*` is reserved for Ryan's own plugins: not enforced in Rig 2.0, where the developer switch is the gate (`rigp validate` warns); from 2.1, a `com.ryanmye.*` id installs only with Ryan's signature (§16) |
| `name` | yes | Display name, 1–64 characters |
| `version` | yes | [Semantic version](https://semver.org), e.g. `"1.2.0"` |
| `author` | yes | Display text, 1–100 characters |
| `description` | no | Display text, at most 1000 characters |
| `kind` | yes | `importer`, `integration` or `content` |
| `minRig` | yes | The lowest Rig release you support, `MAJOR.MINOR.PATCH`, e.g. `"2.0.0"` |
| `entry` | code kinds | The `.js` file Rig loads as a module. Required for `importer` and `integration`; not allowed for `content` |
| `license` | yes | One SPDX licence id (`MIT`, `PolyForm-Noncommercial-1.0.0`) or `LicenseRef-…`. Shown to the user; Rig doesn't enforce it |
| `permissions` | yes | What you ask for (§13). May be `{}`. Must be `{}` for `content` |
| `settings` | no | The settings form Rig draws for you (§5). Not allowed for `content` |
| `settingsVersion` | no | An integer ≥ 1, default 1. Raise it when your settings change shape (§5.3). Not allowed for `content` |
| `importer` | importers | `{ "outputs": [...] }`: what the importer produces, any of `samples`, `pads`, `patches`; each must also be in `permissions.write` |
| `integration` | integrations | `{ "keepPlayingOnDisconnect": true }` (optional field): Rig stays where it is if your outside app drops |
| `content` | content packs | `{ "samples": [...], "patchPacks": [...], "pads": [...] }`: folders in Rig's existing formats; at least one list. Left out by a sound pack (§9.14) |
| `panel` | no | API 1.1 (Rig 2.2), importers and integrations: `{ "title": "Ambient" }`, a tab in Perform's sidebar (§9.6). `title` is the tab's label, 1–12 characters of display text. Needs `"permissions": { "panel": true }` |
| `window` | no | API 1.2 (Rig 2.3), integrations: `{ "entry": "window.html", "title": "Light show", "width": 720, "height": 460, "minWidth"?, "minHeight"? }`, a window of the plugin's own (§9.8). `title` is 1–24 characters of display text. Needs `"permissions": { "window": true }` |
| `sounds` | no | API 1.2 (Rig 2.3), integrations: 1–32 recordings of the package (1–64 from API 1.3, 1–320 from API 1.6), `{ "id", "file", "label", "loop"?, "gain"?, "credit"? }` (§9.9). Needs `permissions.sounds` |
| `soundPack` | no | API 1.6 (Rig 2.8), integrations: a folder of sampled instruments that comes with the plugin into My Samples (§9.12). From API 1.7 (Rig 2.9) alone in a `content` manifest: a sound pack (§9.14) |

Only the block for your own kind is allowed: an importer can't carry an `integration` block, and so on.

### 4.3 Text, paths and patterns

- **Display text** (`name`, `author`, `description`, every `label`, choice values, item names, `status` and
  `ui.notify` text) has no control characters (C0, DEL, C1), no line or paragraph separators, no bidi controls
  (U+061C, U+200E, U+200F, U+202A–U+202E, U+2066–U+2069), no invisible characters (U+200B, U+2060–U+2064, U+FEFF), no
  interlinear annotation (U+FFF9–U+FFFB), no tag characters (U+E0000–U+E007F) and no lone surrogates, and at most 4
  combining marks in a row. U+200C and U+200D are allowed (emoji and some scripts need them). Labels are 1–200
  characters. The SDK's `cleanText(text, max)` makes any string fit. The schemas' `plainText` pattern is an ECMA-262
  pattern in Unicode mode (`\u{…}`, `\p{…}`); an ICU host writes `\u{E0000}` as `\x{E0000}`.
- **Paths** in the manifest (`entry`, content folders) and in staging are relative ASCII paths: segments of letters,
  digits, `_`, `-`, `.` and space that start with a letter, digit or `_` and don't end in a space or `.`; at most 255
  characters a segment and 1024 a path. So `..`, `/x`, `.x`, `~x`, `a//b`, `C:x` and backslashes are all refused.
- **Patterns match the whole value**, and no value matched by a pattern may contain a line terminator. (A host whose
  regex engine lets `$` match before a final newline, such as `NSRegularExpression`, must anchor with `\z` or refuse
  line terminators first.)
- Sizes are in characters (Unicode code points) unless they say bytes.

### 4.2 Example

```json
{
  "api": "1.0", "id": "com.example.hello-importer", "name": "Hello importer", "version": "1.0.0",
  "author": "Ryan Ye", "kind": "importer", "minRig": "2.0.0", "entry": "main.js", "license": "MIT",
  "permissions": {
    "read": [{ "pick": "folder", "label": "A folder of WAV files named by note", "types": [".wav"] }],
    "write": ["samples"], "convert": true, "quotaGB": 2 },
  "importer": { "outputs": ["samples"] },
  "settings": [{ "key": "release", "type": "number", "label": "Release (s)", "min": 0, "max": 5, "default": 0.3 }]
}
```

More: `examples/manifests/` (the first two plugins Rig plans: an importer and a set-list follower).

## 5. Settings

### 5.1 Field types

Every field has `key` (a letter, then letters, digits or `_`, up to 64), `type` and `label`; `required: true` is
allowed on any type. Keys must be unique.

| Type | Value your plugin sees | Extra fields |
|---|---|---|
| `text` | a string of at most 1024 characters, `mini?` | `default` (string) |
| `number` | a number, or `null` when switched off | `default`, `min`, `max` (numbers; `min ≤ default ≤ max`); `off: true` adds an Off switch |
| `bool` | `true` or `false` | `default` (boolean) |
| `choice` | one of the choice values, `mini?` | `choices: [{value, label}]` (required, 1–64 of them, values 1–64 characters and unique); `default` (a value) |
| `lan-host` | a host name or IP address, at most 253 characters | `default` (string). Rig checks it is on the local network when it is used (§13) |
| `secret` | a string of at most 1024 characters | none: a secret has no default. Rig masks it and never logs it |
| `map` | an object of at most 64 names (1–64 characters) to numbers or strings of at most 256 characters | `default` (object) |

At most 32 fields. All values together are at most **16 KiB** of JSON, so `welcome.settings` always fits in a message.

**Secrets.** Rig stores `secret` values in the macOS Keychain (service
`com.ryanmye.worshiprig.native.plugin.<id>`), not with the other settings, which live in Rig's preferences. A secret
never appears in Rig's log, a diagnostics export, a backup, or a settings export, and `$setting:` can't point at one.
When Rig refuses a message, it logs the type and method only, never the arguments, so a refused call can't echo a
secret into the log. Rig also redacts any secret value it finds in your `log` text, including one split up by invisible
characters or combining marks.

### 5.2 Values

- Rig draws the form, checks values against the field, and stores them. You get them in `welcome.settings` and from
  `settings.get`, as one object keyed by `key`.
- A field the user never set has its `default`. A field with neither value nor default is absent from the object.
- A plugin with a `required` field is not started (an importer can't Run) until the field has a value: Rig says
  "fill in its settings first". If the user clears a required field while the plugin runs, it keeps running and gets
  `settings.changed` without that field; only the next start is refused.
- **How the form edits each type.** A `map` is typed as one `name = value` line per entry (at most 64 lines, blank
  lines ignored, spaces around the name and value trimmed); a value that reads as a number is stored as a number,
  anything else as a string. A `number` with `off: true` has an Off switch, which stores `null`.
- When the user changes settings while you run, you get the event `settings.changed` with the whole new object.
- With the `panel` permission (API 1.1), a plugin may write its own settings too, with `settings.set` (§9.6), except
  `lan-host` and `secret` fields and a field a `net` entry names. You get `settings.changed` the same way.

### 5.3 settingsVersion migration

Raise `settingsVersion` when a new version of your plugin changes what its settings mean (renames a key, changes a
unit). On the first start after such an update, Rig has values stored under an older version:

1. You send `hello`.
2. Rig calls **`settings.migrate {from, to, values}`** on you, before `welcome`. `from` is the stored version, `to` is
   your manifest's. Return `{values}`: the settings in the new shape. With the SDK, pass
   `createPlugin({ migrate(from, to, values) { … return newValues; } })`; with no `migrate`, the SDK returns the values
   unchanged.
3. Rig checks the returned values against your new `settings`: anything that doesn't fit takes its default. It stores
   them under the new version and sends `welcome` with them.

If you fail, time out (5 s), or the stored version is newer than yours (a downgrade), Rig keeps the stored values that
still fit the new fields and uses defaults for the rest. Without stored values (a first install) there is no migration.

## 6. Lifecycle

```text
installed ── start ──▶ starting ── hello ──▶ [settings.migrate] ── welcome ──▶ running ── stop ──▶ bye ──▶ stopped
```

- **Enable is not Start.** Enabling a plugin (approving its sheet) allows it to run; it doesn't start it. The one
  exception: a quiet upgrade (§13) of a plugin that was running starts the new version.
- **Start.** The user starts a plugin by hand (an importer with Run, after picking the files it reads). Every enabled
  plugin, importer or integration, also starts when Rig launches, once the audio engine is up, unless safe start is
  on. A start asked for while the plugin is still stopping runs once the stop has finished.
- **Hello.** Send `hello` as soon as your module runs. It must arrive within **10 s**, and its `api`, `id` and
  `version` must match the installed manifest; otherwise Rig stops the plugin.
- **Welcome.** Rig answers with `welcome`: its own API version, the Rig version, the grants, your settings and your
  run limits. Don't call methods before it arrives: a call before `welcome` is `invalid` (the SDK refuses it locally).
- **Running.** An importer's work is driven by Rig's calls: `importer.scan`, then (after the user ticks items)
  `importer.import`, perhaps `importer.cancel`. An integration does its own work, reporting with `status`.
- **Health.** Rig sends `ping {n}` every 5 s; answer `pong {n}` (the SDK does). No `pong` within 15 s and the plugin is
  dropped and restarted.
- **Stop.** Rig sends `stop {reason}`, waits **2 s** for `bye`, then closes the view. Answer `bye` once you've
  tidied up; don't start new work. Rig stops a plugin on Quit, Disable, Remove, Reload, the developer switch going
  off, a revocation, misbehaviour (§12), or an importer being idle for **600 s**.
- **Idle.** An importer is idle when it has made no call and answered none for 600 s. `progress` messages don't count;
  the clock doesn't run while one of its conversions does. Rig checks every 30 s, so the stop comes between 600 and
  630 s; Rig 2.0 sends no `stop.warning` first (§10).
- **Update from folder** (from 2.1.1; **Reload** behind the developer switch before that, §15) reinstalls the plugin from the folder it was installed from, by the same rules as
  an install: the same permissions reinstall quietly, new ones show the sheet (§13). If that folder now holds another
  plugin (another `id`), Reload refuses with `other-plugin` and changes nothing.
- **While stopping.** Once Rig has sent `stop`, `ui.notify`, `rig.act` and every other call answer `stopped`, except
  `storage.get` and `storage.set`, which still work, and `log`, which is still recorded, so you can save state and say
  why. After `bye`, or when the 2 s run out, nothing more is answered. The SDK does the same: in an `onStop` handler,
  `storage` works and other calls reject with `stopped`; a storage call still unanswered when `bye` goes out rejects
  with `stopped`. Your `fs.open` streams end, and a new request for one gets HTTP 404.
- **Crashes.** If the page's process dies, Rig restarts it after 1 s, then 5 s, then 30 s. Three crashes within 10
  minutes leave the plugin Stopped until the user starts it again. A page WebKit ends for reading `speechSynthesis`
  (§2) is a crash too.
- **Safe start.** Holding ⌥ while Rig launches starts no plugin by itself; the user can still start one by hand.

## 7. Channel

- **Plugin → host:** `window.webkit.messageHandlers.rigPlugin.postMessage(text)`, where `text` is **one message as
  JSON text** (a string, not an object), so its size and syntax can be checked exactly.
- **Host → plugin:** Rig calls `window.__rigPlugin.receive(text)` with one message as JSON text. Define it before you
  send `hello`; Rig sends nothing before `hello`.
- In Rig 2.0 this transport is a small script Rig adds to the page. It hands each message over a `MessagePort` to
  Rig's channel, which runs in a separate script world with its own bucket (100 a second, burst 200, §12): the page
  itself has no native handler. Nothing changes for a plugin.
- The SDK (`rig-plugin.js`) does both; you rarely need this section.

## 8. Messages

### 8.1 Envelope

- Every message is a JSON object with `v: 1` and a type `t`.
- A message is at most **64 KiB** (65 536 bytes of UTF-8 JSON text), with two exceptions: an `out.write` call may also carry
  one chunk, up to 64 KiB plus the base64 of `limits.chunk` bytes, and from API 1.6 Rig's answer to `sounds.list` may be 256 KiB.
- **Readers ignore fields they don't know**, so later minor versions can add fields. Rig refuses an unknown `t`.
- **Each direction has its own types.** A plugin sends only `hello`, `call`, `result`, `status`, `progress`, `log`,
  `pong` and `bye`; Rig sends only `welcome`, `call`, `result`, `event`, `ping` and `stop`. The schema's entry points
  `#/$defs/fromPlugin` and `#/$defs/fromHost` hold these rules, including which methods each side may call (§9.1).
  Rig validates a plugin's messages against `fromPlugin`.
- A plugin message of the wrong direction (a `welcome`, `event`, `ping` or `stop` from a plugin) is refused as
  `invalid` and counts toward "20 in a minute → stopped" (§12). A `call` to a method that goes the other way (a plugin
  calling `importer.scan`) answers `unknown-method`.
- **Rig stamps the source.** Rig knows which plugin a message came from by the view it arrived on, and marks
  everything it does for the plugin `by: "plugin:<id>"`. Any `by`, `tier` or `source` field a plugin puts
  in a message is ignored (as an unknown field) and never trusted.

### 8.1.1 Message budgets

Every message must fit in 64 KiB (but for the two of §8.1). These caps keep each one inside it:

| Message | Cap |
|---|---|
| `welcome` | `settings` ≤ 16 KiB of JSON (§5.1); `grants.read` ≤ 16 handles |
| Calls waiting for Rig's answer | ≤ 256 per plugin; one more answers `busy` |
| `status`, `ui.notify` | `text` ≤ 80 characters |
| `log` | `text` ≤ 2048 characters |
| `progress` | ≤ 100 items, each `name` ≤ 128 characters, each count ≤ 2^40; send only the items that changed |
| `fs.list` result | one page: ≤ `limit` entries (default and most 1000; Rig makes the page smaller if it would pass 60 KiB) |
| `importer.scan` result | one page: ≤ `limit` items (at most 100), each `name` ≤ 128 characters |
| `importer.scan`, a whole scan | ≤ 2000 items in ≤ 40 pages (about 2.6 MB at most), keys unique across pages |
| `sounds.list` result | 64 KiB; 256 KiB from API 1.6, room for the most sounds there can be |
| The SDK's send queue | ≤ 1000 messages and ≤ 32 MiB of text; past either, `call()` answers `busy` |
| `importer.import` call | ≤ 500 keys; Rig sends more in further calls |
| `out.write` call | 64 KiB plus the base64 of one chunk |
| `storage.set` | the value must fit in one message (the whole store is 256 KB) |
| `settings.migrate` result | ≤ 32 values (the 16 KiB settings cap) |
| Your page's own requests (`rig-plugin://<id>/…`) | not messages, but limited too: first load of each file free, then 20 a second, burst 100 (§12.1) |

### 8.2 Message types

| `t` | Way | Fields |
|---|---|---|
| `hello` | plugin → host | `api`, `id`, `version`: must match the installed manifest |
| `welcome` | host → plugin | `api` (the host's), `rig` (its version), `grants`, `settings`, `limits` |
| `call` | both | `id`, `method`, `args` (an object; may be left out when a method takes none) |
| `result` | both | `id` (the call's), `ok`; then `value` when `ok` is true, or `error {code, message}` when false |
| `event` | host → plugin | `name`, `data` (§10) |
| `status` | plugin → host, `mini?` | `state`, `text` (≤ 80 characters, optional) |
| `progress` | plugin → host | `state`, `items[]`, `done`, `failed`, `total` (all but `state` optional) |
| `log` | plugin → host | `level` (`debug`, `info`, `warn`, `error`), `text` (≤ 2048 characters) |
| `ping` | host → plugin | `n`, an integer |
| `pong` | plugin → host | `n`, the ping's |
| `stop` | host → plugin | `reason` |
| `bye` | plugin → host | none |

**`call` and `result`.** Either side can call. The caller picks the `id`, unique among its own unanswered calls; each
side numbers its own calls, and a `result` always answers a call that went the other way. Every call gets exactly one
result.

- An `id` is an integer from 0 to 2^53−1 (9 007 199 254 740 991), or a string of 1–64 printable ASCII characters
  (`!` to `~`, no space). Ids compare by JSON type and value: `1` and `"1"` are different ids; `1.0` parses as `1`.
- A `call` whose `id` repeats one of the caller's still-unanswered calls is `invalid`: Rig counts it and sends no
  answer (the first call with that id is still answered); the SDK ignores such a host call and logs a warning.
- At most **256** of a plugin's calls may wait for Rig's answer at once; one more answers `busy`.
- A `result` must answer a call the other side made and hasn't had answered yet. A `result` for an unknown id, or a
  second `result` for the same call, is `invalid` (Rig counts it toward "20 in a minute → stopped"; the SDK ignores it).

**`welcome`.** `grants` repeats what the user granted. For an importer, `grants.read` is a list of **handles**
`{h, label}`, one per file or folder the user picked, where `label` is the picked item's name. The list is in the order
of the manifest's `read` entries. An entry with no usable pick (never picked, forgotten, its file or folder is gone, or
it couldn't be opened within 2 s, as on a hung network volume) has **no handle and no placeholder**: the list is shorter
than `read`, and every later handle moves up one place. So handle *i* is the *i*-th entry that has a pick, not always
`read[i]`; when it matters, tell picks apart by what `fs.stat` finds. At most 16. For an integration, `grants.read` is a
list of topics. Other keys repeat the granted manifest permissions. `limits` holds this run's numbers: `quotaGB`
(importers) and `chunk` (the largest decoded `out.write` chunk, in bytes); Rig may add others.

**`status`.** `state` is one of `ok`, `connecting`, `retrying`, `bad-config`, `warning`, `error`; Rig shows it as the
plugin's status light. `text` says why. (The call `status.set` does the same with a result.) Rig refuses a `status`
or `ui.notify` whose text isn't display text (§4.3) rather than cleaning it (the SDK's `cleanText` makes text fit);
`log` text is cleaned for display instead.

**`progress`.** For importers. `state` is `scanning`, `importing`, `done`, `failed` or `cancelled`. Each item is
`{key, name?, state, done?, total?}` with `state` one of `waiting`, `converting`, `done`, `failed`, `cancelled`.
Send only the items that changed since your last report (at most 100); Rig keeps the latest state per `key`. An item
has **only** those five fields: Rig refuses a `progress` whose item has any other (`invalid`), and the SDK drops
other fields before it sends. Every count (`done`, `failed`, `total`, and an item's `done` and `total`) is an
integer from 0 to 2^40. At most 10 a second: Rig drops the extra ones without an answer. The SDK coalesces, merging
items by `key` so none is lost.

**`stop`.** `reason` is a short word. Today's reasons are `quit`, `disable`, `remove`, `reload`, `developer-off`,
`revoked`, `idle`, `suspended`, `mismatch` (a `hello` that didn't match) and `user`. `user` also covers an importer
that ignored `importer.cancel` (§9.3). More may come: treat any reason the same way.

## 9. Methods

### 9.1 Method index

Calls go plugin → host unless the Way column says host → plugin. "Needs" is the permission (§13).

| Method | Way | Kind | Needs |
|---|---|---|---|
| `rig.info` | plugin → host | all | — |
| `settings.get` | plugin → host | all | — |
| `settings.migrate` | host → plugin | all | — |
| `storage.get` | plugin → host | all | — |
| `storage.set` | plugin → host | all | — |
| `status.set` | plugin → host | all | — |
| `ui.notify` | plugin → host | all | `notify` |
| `panel.set` | plugin → host | importer, integration | `panel` (API 1.1) |
| `panel.update` | plugin → host | importer, integration | `panel` (API 1.1) |
| `settings.set` | plugin → host | importer, integration | `panel` (API 1.1) |
| `fs.list` | plugin → host | importer | `read` |
| `fs.stat` | plugin → host | importer | `read` |
| `fs.open` | plugin → host | importer | `read` |
| `out.begin` | plugin → host | importer | `write` |
| `out.write` | plugin → host | importer | `write` |
| `out.mkdir` | plugin → host | importer | `write` |
| `out.commit` | plugin → host | importer | `write` |
| `out.abort` | plugin → host | importer | `write` |
| `convert` | plugin → host | importer | `convert` |
| `convert.cancel` | plugin → host | importer | `convert` |
| `importer.scan` | host → plugin | importer | — |
| `importer.import` | host → plugin | importer | — |
| `importer.cancel` | host → plugin | importer | — |
| `rig.get` | plugin → host | integration | `read` (topics) |
| `rig.subscribe` | plugin → host | integration | `read` (topics) |
| `rig.act` | plugin → host | integration | `actions` |
| `net.ws.open` | plugin → host | integration | `net` |
| `net.ws.send` | plugin → host | integration | `net` |
| `net.ws.close` | plugin → host | integration | `net` |
| `net.http` | plugin → host | integration | `net` |
| `action.invoke` | host → plugin | integration | `exports` |
| `play.start` | plugin → host | integration | `play` (API 1.1) |
| `play.notes` | plugin → host | integration | `play` (API 1.1) |
| `play.stop` | plugin → host | integration | `play` (API 1.1) |
| `play.level` | plugin → host | integration (API 1.3) | `play` |
| `play.spots` | plugin → host | integration (API 1.4) | `play` |
| `surround.set` | plugin → host | integration (API 1.4) | `play` or `sounds` |
| `soundPack.get` | plugin → host | integration (API 1.6) | none; a `soundPack` in the manifest |
| `keys.listen` | plugin → host | integration (API 1.7) | `keys` |
| `setlist.set` | plugin → host | integration (API 1.1) | `setlist` |
| `setlist.undo` | plugin → host | integration (API 1.1) | `setlist` |
| `window.open` | plugin → host | integration (API 1.2) | `window` |
| `window.close` | plugin → host | integration (API 1.2) | `window` |
| `window.send` | plugin → host | integration (API 1.2) | `window` |
| `sounds.list` | plugin → host | integration (API 1.2) | `sounds` |
| `sounds.play` | plugin → host | integration (API 1.2) | `sounds` |
| `sounds.set` | plugin → host | integration (API 1.2) | `sounds` |
| `sounds.stop` | plugin → host | integration (API 1.2) | `sounds` |
| `sounds.import` | plugin → host | integration (API 1.2) | `sounds` |
| `sounds.remove` | plugin → host | integration (API 1.2) | `sounds` |
| `songs.make` | plugin → host | integration (API 1.4) | `songs` |
| `songs.list` | plugin → host | integration (API 1.4) | `songs` |
| `songs.read` | plugin → host | integration (API 1.4) | `songs` |
| `songs.remove` | plugin → host | integration (API 1.4) | `songs` |
| `instruments.find` | plugin → host | integration (API 1.4) | `songs` |

A method outside your kind answers `unknown-method`; one you lack the permission for answers `no-permission`.

Rig checks a call's method name **before** it applies the schema: a name it doesn't know, or one that goes the other
way, answers `unknown-method` (the schema's `method` enum lists 1.0's methods, and would say `invalid`). Then a known
method's `args` are checked against the schema (`invalid`), then the permission (`no-permission`).

### 9.2 All kinds

- **`rig.info {}`** → `{rig, api, methods}`: the Rig version, the host's API version, and the methods this host has.
- **`settings.get {}`** → the settings object (§5.2).
- **`settings.migrate {from, to, values}`** (host → plugin) → `{values}`. See §5.3.
- **`storage.get {key}`** → the stored JSON value, or `null`. **`storage.set {key, value}`** → `null`; a `null` value
  deletes the key. Keys are 1–128 characters. The whole store is at most **256 KB** of JSON; a write past that answers
  `too-large`. Storage survives restarts and updates, and is deleted with the plugin.
- **`status.set {state, text}`** → `null`. The same as a `status` message, with an answer.
- **`ui.notify {text}`** → `null`. A toast in Rig, `text` 1–80 characters of display text (§4.3), at most one per
  10 s.

### 9.3 Importers

The user picks files and folders before a run (your `read` permission says what to offer). You get **handles**, never
paths: opaque ids of 1–64 characters of `A-Z a-z 0-9 _ -`.

**Picks and what they show.**

- Each `read` entry has its own picker. Rig keeps the pick bound to that entry's **index**, with the entry's `pick`,
  `label` and `types`. A new version that changes the entry at that index in any way (its `pick`, `label` or
  `types`), or moves entries around, voids the pick: the user is asked again. Rig can forget one pick or all of a
  plugin's picks; a running importer is then stopped with reason `revoked`.
- A folder pick lists its folders and the files whose extension is in the entry's `types` (compared without case);
  nothing else is listed or opened. A file pick is that one file.
- **Hidden items** (a name starting with `.`, or a file or folder with the hidden flag) are never listed or opened.
- A **symlink** is listed only when its target is inside the picked folder and not hidden. **Hard links** are ordinary
  files and are accepted.
- A path where a handle goes, a handle from another plugin or run, or one Rig never gave out answers `scope`; a value
  that isn't a string is `invalid`. An entry that has gone since it was listed (deleted, or moved out of the pick)
  answers `scope` from `fs.list`, `fs.stat` and `fs.open`.
- A run hands out at most **100 000** handles (picks and listed entries); past that, `fs.list` answers `too-large`. A
  folder of more than **20 000** entries answers `too-large` from `fs.list`.

**Reading.**

- **`fs.stat {h}`** → `{name, kind, bytes}`: `kind` is `file` or `folder`; `name` has no path.
- **`fs.list {h, cursor?, limit?}`** → `{entries: [{h, name, kind, bytes}], next?}` for a folder handle, one page at a
  time. `limit` is 1–1000 (default 1000); Rig may return fewer so the result stays under 60 KiB. If `next` is present,
  call again with `cursor: next` for the next page; its absence means the end. A cursor is an opaque string of 1–256
  printable ASCII characters, good only for that handle and this run. Each entry has its own handle.

  **How Rig makes cursors.** A cursor is a random token that names an entry in Rig's own table for this run (handle,
  position), or a token Rig authenticates (an HMAC with a per-run key) over the same. It never encodes a path or an
  offset that Rig trusts as given. An unknown, expired or forged cursor, or one made for another handle, answers
  `scope`. Replaying a cursor within the run returns the same page, which is harmless. Rig 2.0 keeps at most 256
  cursors a run (the oldest unused one goes first), each for 600 s after its last use.
- **`fs.open {h}`** → `{url, bytes}` for a file handle. `url` is on your own origin (`rig-plugin://<id>/~f/<h>`) and
  supports HTTP `Range`, so you can `fetch` a 12 GB file in pieces without base64. These streams have their own limits,
  apart from §12.1:
  - **4 running and 4 waiting** per plugin, and 8 running across all plugins. Past them, HTTP 503.
  - New stream requests take from a bucket of **40 a second, burst 80**; over it, HTTP 503. Each 503 counts as a
    rate-limited event (§12).
  - One response carries at most **16 MiB**: a longer `Range` is cut short, and `Content-Range` says where it ends.
    A request without a `Range` for a file over 16 MiB answers **413**; a multi-range or unsatisfiable `Range`
    answers **416**. Only `GET` (anything else: 405).
  - Once Rig has sent `stop`, streams end and a new request gets 404.

**Writing.** Each `importer.import` call names its own staging area `out`. Rig deletes the area when that call is
answered, and an `out` from another call answers `scope`.

- **`out.begin {out, kind, slug}`** → `null`. Starts one item in `out`. `kind` is `samples`, `pads` or `patches` (it
  must be in your `write` permission); `slug` is the folder name it will get (`a-z 0-9 -`, up to 64). One item is
  open per `out` at a time: `out.commit` or `out.abort` before the next `out.begin` (`busy` otherwise).
- **`out.write {out, path, b64, append?}`** → `null`. Writes base64 data (at most `limits.chunk` bytes decoded; more
  answers `too-large`) to `path` inside the open item. `append: true` adds to the file; otherwise it is created or
  replaced. `path` is a staging path (§4.3) of at most **16** segments: one that isn't (`..`, absolute, a dot name,
  too deep) answers `scope`, and one that clashes with another in the item (only case differs, or a file where a
  folder is) answers `invalid`. At most 8 writes may wait at once (one more: `busy`), and a write to a path a
  conversion is still writing answers `busy`. A write that answers `timeout` may or may not have landed (it may have
  been sent before it timed out), so don't retry an `append` blindly: write the file again from the start, or
  `out.abort` the item.
- **`out.mkdir {out, path}`** → `null`. The same path rules.
- **`convert {src, dst, format, rate?}`** → `{bytes}`. Rig converts audio for you: `src` is a granted file handle or
  `"<out>:<path>"` in the same open item; `dst` is `"<out>:<path>"`, ending `.m4a` for `aac` or `.wav` for `wav`;
  `format` is `aac` or `wav`; `rate` is 44100 or 48000 (default 48000). This is how most of an import's bytes should
  be produced: far faster than writing them yourself.
  - Rig reserves the output against the quota before it starts: the 16-bit PCM size of the source at `rate` (for
    `aac`, 192 kb/s per stereo pair) × 1.25 + 1 MiB. Over the quota or the disk floor, the conversion doesn't start.
  - At most 2 run and 16 wait per run (one more: `busy`); each may take 120 s (then `timeout`). Writing a file a
    conversion is still writing, or reading one as `src`, answers `busy`.
  - An 8-channel source converted to `aac` answers `failed` (macOS's converter refuses it); convert it to `wav`, or
    to fewer channels first.
- **`convert.cancel {}`** → `null`. Every conversion of yours still running answers `cancelled`.
- **`out.commit {out, manifest?}`** → `{installed, rescanned}`. `installed` is the folder name. In order, Rig:
  1. deletes the item's `raw/` folder and walks what is left;
  2. checks the files against the kind's list below, each file's header against its extension, and the `samples`
     `manifest`; macOS's audio framework must open each audio file it can read;
  3. checks for **collisions**: a slug already in the destination (in any case), or, for `samples` and `patches`, a
     slug in another My Samples folder, answers `failed` with a message that starts `exists`. Rig never replaces
     anything;
  4. checks the free-disk floor on the destination's disk (`too-large`);
  5. copies the files into a hidden folder in the destination, with mode 0644 and `com.apple.quarantine` on each, as
     a browser does for a download, and has Rig's own scanner (My Samples, My Pads or patch packs) read it, which must
     take in all of it (`invalid` otherwise);
  6. for `samples`, checks that no instrument id is one My Samples already has, or one any importer installed since
     (`failed`, `exists`);
  7. moves the folder into place in one step, which fails rather than replace a folder that appeared meanwhile.

  **A commit is atomic per item**: the item is installed whole or not at all. A refused item is not deleted: Rig moves
  it to a quarantine folder of the plugin's, with the reason (details in [`permissions.md`](permissions.md#write)).
  `rescanned` says whether Rig has already rescanned the library for this item. In Rig 2.0 it is always `false`: Rig
  rescans once per `importer.import` call, after you answer it.

  **Destinations:** `samples` and `patches` go to My Samples' first folder (`~/Music/Worship Rig/Samples`); `pads`
  go to `~/Music/Worship Rig/Pads`.

  **A commit installs only these files** (details in [`permissions.md`](permissions.md#write)):
  - `samples`: `manifest.json` (Rig writes it from the required `manifest` argument, replacing any staged file of
    that name) and the audio files it names, with the extensions My Samples scans: `.mp3 .wav .m4a .aac .caf .aif
    .aiff .flac .ogg .oga .opus .webm`. Each must exist and be a conversion output or parse as its type. A file the
    manifest doesn't name is refused. Every path the `manifest` names (a layer's folder, each file) must be a
    staging path (§4.3) inside the item; anything else, such as `..`, an absolute path or another item's folder, makes
    the commit `invalid`. The manifest's keys are limited too (permissions.md).
  - `pads`: audio files with the extensions My Pads scans: `.mp3 .wav .m4a .ogg .flac .aiff .aif`; at most 4 folders
    deep and 2000 files.
  - `patches`: `songs/*.json`, each a song export (an object) or a list of 1–100 of them, ≤ 1 MiB; ≤ 200 files and
    ≤ 8 MiB in all; and an optional `pack.json` (≤ 64 KiB, `{"mode"?: "auto" | "bank", "name"?}`, `name` display
    text of 1–200 characters).

  Anything else (another extension, an executable or script type, a symlink) makes the commit `invalid`.
- **`out.abort {out}`** → `null`. Deletes the open item's staging.

Rig calls you:

- **`importer.scan {roots, cursor?, limit?}`** → `{items: [{key, name, out, bytes}], next?}`. `roots` are the granted
  handles (at most 16). Rig asks for one page at a time: return at most `limit` items (1–100, default 50; Rig 2.0 asks
  for 100) and, if there are more, a `next` cursor (1–256 printable ASCII characters, meaning whatever you like; Rig
  passes it back as given and never interprets it); Rig calls again with `cursor: next` until a page has no `next`.
  `key` is yours (1–64 printable ASCII characters, unique in this scan); `name` is display text of 1–128 characters;
  `out` is `samples`, `pads` or `patches`; `bytes` is your estimate. Rig shows the list and the user ticks items. The
  whole scan, all pages, may take at most **10 minutes**. With nothing picked, Rig doesn't call you: the scan is
  refused first ("nothing picked").

  **A whole scan is capped** (review R2-S1): at most **2000 items** in at most **40 pages**. A page past either cap
  answers `too-large`, and the scan fails. A key that repeats across pages (or within one), or a page that has a
  `next` but no items, is `invalid`, and the scan fails too. A call without `cursor` starts a new scan. The SDK makes
  the same checks on your answers before it sends them, so you see these errors in testing.
- **`importer.import {keys, out}`** → `{imported, failed}`. Import the ticked keys (at most 500 per call; Rig calls
  again for more) into staging area `out`. Report `progress` as you go. One call may take an hour; then Rig sends
  `importer.cancel`.

  **Await your `out.commit` calls before you answer.** Rig rescans and reports the run's items when you answer, and
  deletes `out`. A commit still in flight then still installs, but it lands late: Rig rescans for it separately and
  reports it to the user on its own, as a late import, and it isn't in your answer's counts. The SDK's handler
  answers when its promise settles, so `await` each commit inside it.
- **`importer.cancel {}`** → `null`. Stop the running scan or import soon; it should answer `cancelled`. The SDK aborts
  the `signal` your handler was given. An `importer.import` still unanswered 10 s after a cancel (the user's, the
  run's abort, or the hour's timeout) is answered `cancelled` by Rig, and the plugin is stopped with reason `user`.

**A run's budget.** One run (from `welcome` to stop) may write at most `quotaGB` bytes and **2000 files** to staging,
and must leave Rig's free-disk floor (**25 GB**) free from the first write on. The file count includes each folder
`out.mkdir` makes and each conversion. Past any of them, the call answers `too-large` and the run aborts: Rig sends
`importer.cancel`, stops your conversions and empties staging, and every later `out.*` or `convert` call answers
`too-large`. **Items already committed stay installed.**

### 9.4 Integrations (draft, Rig 2.1)

- **`rig.get {what}`** → the current value of a topic you may read.
- **`rig.subscribe {topics}`** → `null`; from then on you get `state.<topic>` events.
- **`rig.act {name, args?}`** → the action's result. `name` must be in your `actions` permission; `args` is an array.
- **`net.ws.open {url}`** → `{sock}`. `url` is `ws://` or `wss://` to a host and port your `net` permission allows.
  **`net.ws.send {sock, text}`**, **`net.ws.close {sock}`** → `null`. Incoming messages and closes arrive as events.
- **`net.http {url, method?, headers?, body?}`** → `{status, headers, body}`. `method` is `GET` (default), `POST`,
  `PUT` or `DELETE`.
- Rig calls **`action.invoke {name, args?}`** when the user fires one of your `exports` from a pedal or MIDI Learn.

Topic values (each `null` when there is nothing to say, for example no current song):

| Topic | Value |
|---|---|
| `song` | `{id, name, key, playKey, tempo, timeSig, index, cued, places}`. `key` is the key the song sounds in, `playKey` the key the player's hands use (they differ under Easy Transpose); key names are `C Db D Eb E F F# G Ab A Bb B`, minor `Cm C#m Dm Ebm Em Fm F#m Gm G#m Am Bbm Bm`. `index` is the song's place in the set list, `cued` the id of a cued song. `places` (Rig 2.2) lists the song's filled places, in order: `[{place, name, kind, group, muted}]`, `place` the index you aim `play.notes` at (0-based; Rig's Edit view counts from 1), `name` the sound's name as Perform shows it, `kind` one word: `piano`, `keys`, `organ`, `pad`, `synth`, `lead`, `bells`, `guitar`, `bass`, `strings`, `choir`, `drone` or `other` (more words may come: treat one you don't know as `other`), `group` the sound picker's group (may be empty), `muted` whether the place is muted (notes aimed at it still play, at its muted level) |
| `setlist` | `{id, name, index, songs: [{id, name, key, tempo}], more}` |
| `snapshot` | `{songId, n, count}` (`n` 0-based, `null` when none plays) |
| `transport` | `{click: {on, counting, available}, tempo, timeSig}` |
| `lock` | `{locked}` |
| `library.index` | `{songs: [{id, name, key, tempo}], more}` |
| `library.charts` | `{id, name, chart: {text, format?, key?} \| null, truncated}` |

### 9.5 Playing notes (API 1.1, Rig 2.2)

With the `play` permission an integration decides **which notes, when**; Rig plays them on the user's own instruments,
with its own engine. A plugin never makes a sound itself and never touches a fader, a sound or a song. Rig enforces
every cap below; your plugin can't change one.

- **`play.start {away?}`** → `{now: 0, caps}`. Opens a play session. `away` (**API 1.7**, Rig 2.9), 0.1 to 5 seconds: once the player plays, or you
  call `play.stop`, your notes are gone within so many seconds, whatever their places' release; without it they ring out as the places do. `caps` are the numbers below, and `places`: `true`
  when notes can be aimed at one place (Rig on the Mac), and `level` (Rig 2.4): `true` when `play.level` works. Times in `play.notes`
  are **session seconds**: 0 is the moment this call was answered, on Rig's clock. Refused with `busy` while another
  plugin is playing, or within 2 s of the player's last note (unless the user turned on "Keep playing quietly while I
  play" for your plugin). Calling it again while open answers `{now}` (the session's time now).
- **`play.notes {events}`** → `{now, queued}`. `events` is a list of 1–64 `{at, note, vel, dur, place?, fade?, spot?}`:
  - `at`: session seconds, at most **10 s** ahead of now. Up to 1 s late plays at once; later is `invalid`.
  - `note`: a whole number from **21 to 108** (an 88-key piano). It is a physical note, as a keyboard plays it: the
    song's Easy Transpose and Perform's transpose apply, and it sounds on **every place of the current song whose key
    range covers it**. (On the Mac, a place filtered to one of the player's keyboards or to a MIDI channel doesn't
    play plugin notes.) Read the `song` topic's `playKey` to play in the key the player's hands use.
  - `vel`: a whole number from 1 to **96** (Rig's velocity ceiling).
  - `dur`: **0.05 to 60** seconds. A note already sounding from your plugin on the same place (or with no place) is
    struck again; it is released when its last note ends.
  - `place` (optional): a whole number from **0 to 15**, one of the current song's places (the `song` topic's
    `places[].place`). The note then sounds on **that place only**: its key range and its keyboard / channel filter
    don't apply (you chose the place), its octave, transpose, touch, mono, sustain and level do, and so does the
    song's Easy Transpose. A note aimed at a place that is empty or that the song doesn't have is skipped (no error);
    a muted place is not skipped: the note plays there at the place's muted level (silent while it stays muted).
    After a song switch, `place` means the new song's place. Without `place`, a note plays as described above. When `play.start`'s `caps.places` is `false` (an engine that can't aim at one place),
    a note with `place` is skipped, never played on every place. Rig's caps count every note, aimed or not.
  - `fade` (optional, **API 1.3**, Rig 2.4): **0 to 8** seconds. The note rises from silence to its level over this long
    (an equal-power curve, on top of the sound's own attack), so a voice can enter without being noticed. It takes the
    place of the player's own **Fade in** for that place (Edit › instrument › Advanced), for this note only; `0` means no
    fade, and without `fade` the place's own applies. It shapes **sampled** sounds; a synth or organ plays the note with its
    own attack. A note released while it fades in (a `dur` shorter than its `fade`, a stop) leaves from the level it had
    reached. On a place set to one note at a time, only the first note of a held line fades in. `caps.fadeMax` is the
    longest. The manifest must say `"api": "1.3"`: Rig refuses `fade` (`invalid`) from an older one.
  - `spot` (optional, **API 1.4**, Rig 2.5): the id of one of the session's spots (`play.spots`, §9.11): where the note sits
    round the listener while the user has Surround on.
  - Rig also refuses a call that would make more than **12 note-ons in any one second** (session time), more than
    **16 notes sounding at once**, or more than **256 notes waiting** (`rate-limited`, which counts toward the §12
    suspension). A refused call queues **nothing**: it's all or nothing.
  - `stopped` when no session is open (call `play.start`).
- **`play.level {place?, level, secs, cut?, room?}`** → `{level}` (**API 1.3**, Rig 2.4; `room` API 1.7). Moves the level of **your own notes**, the
  held ones included, from where it is now to `level` over `secs`: a swell or a retreat without new notes.
  - `level`: **0 to 1.5**, 1 = as played. `secs`: **0.05 to 60**. The way there is smooth (it starts and ends gently), and
    new notes start at the level of now. A second call goes on from wherever the first one had got to.
  - `place` (optional): one place, 0 to 15; without it, all of them.
  - `cut` (optional): a low-pass on the same notes, **1000 to 20000** Hz (12 dB an octave; 20000 = open), moved over the
    same `secs`, so a swell can open up as it grows. Without it the cut stays as it is.
  - `room` (optional, **API 1.7**, Rig 2.9): **0 to 1**, how much more of your notes goes to the song's Room, beside the place's own
    send, moved over the same `secs`. Without it it stays as it is. Sampled instruments only, and only when `caps.room` is `true`.
  - It never touches the player's notes on the same place, nor the place's own level. A key the player presses while
    your note holds it becomes the player's: up to its full level at once, out of your reach. The velocity rules
    (96 at most, 40 while the player plays) apply as before; the level comes on top.
  - It is back at 1, and the cut open, when the session ends (for whatever reason) and at a song switch. Notes that are
    ringing out keep the level they have. Rig never saves it.
  - `stopped` without a session; `failed` when `caps.level` is `false`.
- **`play.stop {}`** → `null`. Ends the session and releases every note it started (each instrument's own release
  rings out). Nothing queued plays.
- **Rig ends the session itself**, releases every note your plugin started and sends **`play.stopped {reason}`**:
  - `player`: the player played a note (a key, a MIDI note or an on-screen key; not a pedal or a learned button).
    This is the default. If the user turned on **"Keep playing quietly while I play"** for your plugin (Settings ›
    Plugins), the session goes on instead: a note that starts while the player plays (within 4 s of their last note)
    is played at velocity 40 at most, and you get **`play.player {playing}`** when they start and stop;
  - `panic`: PANIC (also without an open session, see below);
  - `fade` (from Rig 2.3): the user pressed Fade out. Your sounding notes fade away with everything else, and
    `play.start` answers `busy` until it is over. As after `panic`, stay stopped until the user starts you again;
  - `audio`: the audio engine restarted;
  - `page`: Rig's window reloaded.
  Pause all plugins, Stop, Disable, Remove, an update, a revocation or a crash end the plugin's run, and every note it
  started with it (no event: the plugin is stopping). Safe start (⌥ at launch) starts no plugin.
- **PANIC and Fade out reach you without a session too** (from Rig 2.4). Once your plugin has had a session in this run,
  it gets `play.stopped {reason: "panic"}` or `{reason: "fade"}` whether or not one is open now, so a plugin that waits
  for the player to finish knows not to start again by itself. Go on when the user asks for it (a panel button, an
  export). A reload of Rig's window (`page`) is told the same way.
- **A song switch** releases every note, drops every note still waiting to start, and keeps the session: you get
  **`play.released {reason: "song"}`**; queue the next notes (they play on the new song's sounds).
- **A session may stay open with nothing to play** for as long as you like (waiting for quiet after the player
  played, a long rest): Rig doesn't close an idle session or count it against you.
- With **"Keep playing quietly while I play"** on, `play.start` isn't refused while the player plays; your notes are
  capped instead.
- **Timing**: plugin pages aren't throttled while hidden, but timers always jitter: queue notes ahead (up to 10 s) and
  work out times from `now` (each answer's, or the SDK's `rig.play.now()`), not by counting timer ticks.
- Nothing far ahead is queued in the engine: Rig hands each note over a moment (about 0.12 s) before it is due, so a
  stop is immediate. Plugin notes keep the audio awake like any note.

### 9.6 A panel in Perform's sidebar (API 1.1, Rig 2.2)

With the `panel` permission and a `panel` block in the manifest (`"panel": { "title": "Ambient" }`), an importer or an
integration gets its own tab in Perform's sidebar, beside Drone, Setlist, Notes, Click and Chart. The plugin never
draws: it sends a small JSON description of controls, and Rig draws them with its own sidebar components (its themes,
44 px touch targets, Perform Lock rules and VoiceOver labels) and sends the user's input back. The panel is a view of
the plugin's state: Rig keeps item values only to redraw them, and the plugin is the source of truth.

- **`panel.set {items}`** → `null`. Replaces the whole panel. `items` is a list of at most **48 items**, the buttons
  and toggles inside rows counted too (`too-large` past it). Each run starts with no panel: after a restart, send
  `panel.set` again.
- **`panel.update {id, props}`** → `null`. Changes props of one item (`value`, `label`, `disabled`, `pressed`, `text`,
  `options`…). `props` may hold any prop of that item's type except `type`, `id` and `items` (update a row's buttons
  and toggles by their own ids). The changed item must still be valid, or nothing changes (`invalid`). An unknown
  `id`, or no `panel.set` yet in this run, is `invalid`.
- Both are all or nothing: one bad item refuses the whole call and the panel stays as it was. Errors: `invalid`,
  `too-large` (over 48 items), `rate-limited` (§12), `no-permission`, `stopped` (the plugin is being stopped).
- **`settings.set {values}`** → `null`. Writes some of the plugin's own settings (§5), so a panel's toggles and
  choices and the Settings › Plugins form stay one source of truth. Needs the `panel` permission (else
  `no-permission`). `values` is `{key: value, …}` with 1–32 keys, each one the manifest declares in `settings`; each
  value is checked against its field's type, choices and min / max exactly as the Settings form checks it, and `null`
  clears a field that isn't required. An unknown key or a bad value is `invalid`, and nothing is stored (all or
  nothing). Never writable, refused with `invalid` and a message saying why: a field a `net` entry names
  (`$setting:<key>`) or a `lan-host` field (it would move the plugin's network grant), and a `secret` field (a secret
  is typed by the user, in Settings). Rig stores the values, redraws the Settings form if it's open, then sends the
  usual `settings.changed` (§10) with the whole new object.

**Items.** Every item is `{type, id?, …}`. `id` is 1–32 characters of `a-z`, `0-9`, `_` and `-`, unique in the whole
panel (rows included). It is required on an item that sends input and optional on the others (give one to
`panel.update` it). An unknown `type`, or a field that isn't in the table for its type, is `invalid`.

| Type | Props | Input sent |
|---|---|---|
| `heading` | `text` | — |
| `text` | `text`, `tone?`: `"plain"` \| `"muted"` \| `"warn"` | — |
| `button` | `id`, `label`, `style?`: `"primary"` \| `"plain"`, `pressed?` (a toggle look), `disabled?`, `mini?` | `{id}` |
| `toggle` | `id`, `label`, `value` (a boolean), `disabled?`, `mini?` | `{id, value}` |
| `choice` | `id`, `label?`, `options`: `[{value, label}]` (2–48; 2–24 below API 1.6), `value`, `disabled?` | `{id, value}` |
| `slider` | `id`, `label`, `min`, `max`, `step?`, `value`, `valueText?`, `disabled?`, `mini?` | `{id, value}` |
| `row` | `items`: 1–4 buttons or toggles, side by side | — |
| `status` | `text`: one live line, announced politely | — |
| `surround` (API 1.4) | nothing: Rig's own Surround switch (§9.11) | — (`surround.changed` instead) |

- **`mini`** (API 1.5, Rig 2.6; `true` on at most four items, buttons and toggles in rows too, else `invalid`): on the
  menu-bar popover's card, below. For `text`, `status`, `button`, `toggle`, `choice` and `slider`.
- **Strings** are plain text, never HTML. Rig cleans them like other display text (§4.3) and cuts a long one to
  length with "…" rather than refusing it: a `label` at **40** characters, `text` at **200**, an option `label` at
  **24**, `valueText` at **40**. A required string (`text`, a `label` without `?`, an option `label`) that is empty
  after cleaning is `invalid`. Booleans are JSON `true` / `false`.
- **`choice`**: an option's `value` is a string of 1–64 characters or a finite number, unique within the item. The
  item's `value` is one of them, or `null` (nothing picked). Up to 5 options draw as segmented buttons; more draw as
  the sidebar's own list.
- **`slider`**: finite `min` < `max`; `step` > 0 (without one, any value). A `value` outside `min`…`max` is clamped.
  `valueText` (e.g. `"40 %"`) is the value as people should read it.
- **`row`**: only buttons and toggles, at most 4; a row can't hold a row.

**Events** (ordinary events, §10):

- **`panel.input {id, value?}`**: the user used a control. A button sends `{id}`, a toggle `{id, value}` (its new
  boolean), a choice `{id, value}` (an option's value), a slider `{id, value}` (a number: at most 20 a second while it
  moves, and the final value always). Rig draws the user's change at once (the toggle flips, the slider stays where it
  was let go) and keeps it for redraws; confirm or correct it with `panel.update`. Rig drops input over 30 a second.
- **`panel.shown {shown}`**: the panel became visible or hidden (the tab switched, the sidebar folded, Perform left),
  and once at the start of each run, after `welcome`. You may skip updates while it's hidden: Rig keeps the last
  state and redraws it when shown.

**The menu-bar popover** (Rig 2.6): while your plugin has a play session open or a sound playing, Rig's menu-bar popover opens
on a card of your plugin in place of the songs, with a switch between the two. Rig draws it:

- It has the items marked `mini`. With none marked (every plugin from before 1.5) it has the panel's first `status`, first
  `choice`, first `slider` and main button: the first with `style: "primary"`, else the first button or toggle. A good card is a
  start and stop button, the choice people change most, a level, and a status that says what plays, or that it waits
  because the user is playing.
- Rig orders them: choices (as previous / name / next, whatever their number), text and status (two lines), buttons and toggles
  side by side, sliders.
- Input there is `panel.input` like any other, and `panel.shown` is `{shown: true}` while the card shows, also when the tab
  doesn't. A plugin without a panel gets a card with its name and Stop, which stops the plugin.
- When it stops, the card stays until the popover closes. A plugin the player's note stopped stays in the switch as paused.

**Where and how Rig shows it:**

- Each enabled plugin with a `panel` is a sidebar module, in the same customize list as Rig's own (the ⋯ popover and
  Settings › Perform layout). A new plugin panel is added shown, at the end, the first time; after that the user's
  choice is kept. The tab's body starts with a small header line naming the plugin ("*Name* · plugin"), so it's clear
  the panel is the plugin's, not Rig's.
- The Mac app only (where plugins run). In Rig 2.2 the panel isn't on the iPad app or the phone or laptop remote.
- While the plugin isn't running (stopped, paused, crashed, safe start), the tab stays and says "*Name* isn't
  running", with a **Start** button when Settings › Plugins could start it. Disabling or removing the plugin removes
  the tab (the shown or hidden choice is kept for a reinstall).
- Under Perform Lock, panel controls need the same hold as Rig's other sidebar controls. They never take Space or Esc
  from the pedal or PANIC. A panel can't open overlays or popovers, and PANIC stays reachable.

### 9.7 Building setlists (API 1.1, Rig 2.2)

Needs the `setlist` permission (integrations, `"api": "1.1"`, `"minRig": "2.2.0"`). A plugin builds a setlist from
songs **already in the user's library** and may set those songs' keys, so Rig's set matches a plan made elsewhere
(a church planning service, a set list app). It never adds, deletes or renames songs, never changes a song's sounds,
snapshots or notes, never touches a setlist the user made, and never selects a setlist or a song.

- **`setlist.set {name, items, hands?}`** → `{id, created, songs, keys}`.
  - `name`: 1–60 characters (Rig cleans it like other plugin text). Rig looks for a setlist of this name that **this
    plugin** made: found, its songs are replaced (Perform stays on the current entry when that song is still there);
    not found, a new setlist is added at the end of the list. A setlist of that name that the user (or another
    plugin) made → `busy`, and nothing changes.
  - `items`: 0–100 of `{song, key?}`. `song` is a library song id (`library.index`, so ask for
    `"read": ["library.index"]`); an unknown id → `invalid`. The same song may appear twice (a reprise), but not in two
    keys. `key` is the key the band should hear, a Rig key name (`C Db D Eb E F F# G Ab A Bb B`, minor with `m`:
    `C#m`, `Bbm`…; the other spelling of the same pitch is accepted, `A#`, `Gb`). A song's major/minor doesn't change:
    `Em` for a song in G major sets G (the relative key, the same notes).
  - `hands`: how a key is applied. `"follow"` (default) works like Perform's key grid: the hands move with the key and
    the song's Easy Transpose amount stays, so a song with no transpose is played in the new key (read from the plan's
    chart). `"keep"` works like Perform's transpose: the hands stay and Easy Transpose takes up the difference.
  - The key is the song's own key, as Perform's transpose sets it: it changes the song wherever it is used.
  - `created`: a new setlist; `songs`: its entries; `keys`: the songs whose key changed.
  - All or nothing: a refused call changes nothing. Rig shows "<Plugin> built “<name>”" with an **Undo** button.
- **`setlist.undo {}`** → `{undone}`. Takes this plugin's last `setlist.set` back (one level, until Rig's window
  reloads): a setlist it made is removed, a replaced one gets its earlier songs, and every key it changed goes back,
  except what the user changed since. `undone: false` when there is nothing to undo.
- **Errors:** `invalid`, `too-large` (over 100 items, or a 21st setlist from one plugin), `busy` (the name is someone
  else's setlist), `locked` (Perform Lock is on), `failed` (the library is read-only), `no-permission`,
  `rate-limited`, `stopped`.
- **Rate:** `setlist.set` and `setlist.undo` together, 1 a second, burst 3 (§12).

### 9.8 A window of the plugin's own (API 1.2, Rig 2.3)

Needs the `window` permission (integrations, `"api": "1.2"`, `"minRig": "2.3.0"`) and a `window` block in the manifest.
The plugin gets one window for a visual interface it draws itself, the way instrument plugins do in other hosts. The
panel (§9.6) stays the way to appear inside Perform: a plugin never draws in Rig's own window.

**The window's page** is `window.entry`, a second page beside your main one. Rig runs it in a view of its own, in a
process of its own, on your plugin's origin.

- It is locked down as the main page is (§2): only your package's files, the same Content Security Policy, no network,
  no new windows, no going to another page, no downloads, no file panels or dialogs. The policy has no `unsafe-inline`,
  so **scripts and styles go in files**: an inline `<script>`, a `<style>`, a `style="…"` or an `onclick="…"` does
  nothing (`rigp validate` warns). Setting `element.style` from a script works.
- **It has no Rig API.** `rig-plugin.js` doesn't run there. It has one object, `window.rigWindow`, there before any
  script of yours runs:
  - `rigWindow.send(data)` → a boolean. Any JSON value, to your main page (`window.message`). `false`: it isn't JSON, it
    is too large, or you are over the rate; it was dropped.
  - `rigWindow.onMessage(fn)` → an unsubscribe function. `fn(data)` for each `window.send` of the main page. Messages that
    came before the first `onMessage` wait for it (the newest 120).

  `sdk/js/rig-window.js` wraps the two, and also lets the page open in a plain browser while you work on it.
- **It is silent.** Media elements and Web Audio are off: PANIC couldn't stop them. To make sound, play notes (§9.5) or
  recordings (§9.9).
- Off as well: full screen, picture in picture, pointer lock, the clipboard API, the share sheet, dragging anything out
  of the page or dropping anything into it, and the right-click menu but for Copy and Paste. The user can still copy
  and paste in a text field.
- It isn't kept awake: covered, minimised or on another desktop, WebKit may slow its timers and stop its drawing. Your
  main page and its notes never depend on it, so keep all state there.

**The window** is Rig's. Its title is "*Name* (plugin)", whatever the page's `<title>` says. Rig remembers its place and
size and brings it back onto a screen that is there. `width` and `height` (the page's, in points) are for the first
time; Rig clamps them to 320×240 … 1600×1200, and `minWidth` and `minHeight` to 320×240 … the size. It is an ordinary
window: it never floats above Rig's, and can't go full screen. When Rig's own window is full screen, it opens over it.

- **Only the user opens it**, with **Open window** in the header of the plugin's sidebar tab (§9.6) or on its page in
  Settings › Plugins, both there while the plugin runs. `window.open` works only within **2 seconds** of the user's own
  input on your panel (a `panel.input`), and one input allows one open; otherwise `refused`.
- **Esc in the window is PANIC**, as in Perform: Rig takes the key before the page sees it, in a text field too. Rig's
  menu shortcuts (⌘. ⌘E ⌘R ⌘, …) work in it, and ⌘← / ⌘→ change songs outside a text field. Space and the other keys go
  to your page; they play no notes.
- It closes with the plugin's run (Stop, Pause all, Disable, Remove, an update, a crash, Quit), and with Rig's window.
- If its page crashes, the window closes and the plugin goes on. The third such crash in 10 minutes stops the plugin,
  as its own third crash would (§6).
- The Mac app only.

**Calls** (your main page):

- **`window.open {}`** → `null`. Opens it, or brings an open one to the front. `refused`: see above.
- **`window.close {}`** → `null`, also when none is open.
- **`window.send {data}`** → `null`. Any JSON value, to the window's page. The whole message must fit in 64 KiB (§8.1).
  `failed`: no window is open, or its page hasn't loaded. `busy`: its page isn't keeping up (120 messages or 4 MiB
  waiting).

**Events** (§10): **`window.opened {}`** when the page has loaded and can be sent to: send it what it should show.
**`window.closed {reason}`**: `user`, `plugin` (`window.close`), `failed` (the page didn't load within 10 s, or didn't
pass Rig's checks) or `crash`. **`window.message {data}`**: what the page sent; Rig drops them over the rate, and when
your main page isn't keeping up. Nothing is sent when the run itself ends.

**Rates:** `window.send` 60 a second, burst 120; `window.open` and `window.close` together 2 a second, burst 4; the
page's `send` 60 a second, burst 120 (§12).

### 9.9 Recordings (API 1.2, Rig 2.3)

With the `sounds` permission an integration plays **recordings**: ones in its package, and ones the user adds to it. Rain
under an ambient pad, a distant thunderclap, a room of people. (For instruments and notes, §9.5.) Rig decodes, resamples,
loops and mixes them itself; your page never gets the audio data or a path, only ids and words. They play beside the
song, through its master: master level, Fade out, the recorder and the meter all apply. A song's own effects don't, but
for the Room share you ask for.

**In the package.** The manifest's optional `sounds` lists 1 to 32 of them (1 to 64 with `"api": "1.3"`, Rig 2.4; 1 to 320 with `"api": "1.6"`, Rig 2.8):

```json
"sounds": [
  { "id": "rain", "file": "sounds/rain.m4a", "label": "Rain", "loop": true, "gain": 0.8, "credit": "A. Person, CC0" },
  { "id": "thunder", "file": "sounds/thunder.wav", "label": "Thunder", "credit": "A. Person, CC BY 4.0" }
]
```

| Field | Meaning |
|---|---|
| `id` | 1 to 32 of `a-z 0-9 -`, unique, not starting with `-` or `u-` (the user's own sounds do) |
| `file` | A file of the package: `.wav`, `.flac`, `.m4a`, `.aac`, `.mp3`, `.caf`, `.aif` or `.aiff` |
| `label` | What the user sees, 1 to 64 characters |
| `loop` | How it plays unless a call says otherwise. Default `false`: once |
| `gain` | 0 to 1, multiplied into every play's gain. Default 1 |
| `credit` | Who made it and under which licence, 1 to 200 characters; Settings › Plugins shows it. `rigp` warns without one |

Mono or stereo, 8 to 192 kHz, 0.05 s to 15 minutes. Rig decodes each file once when it installs the plugin, and refuses the
install with the reason if one can't be played. A package with a `sounds` list may be 256 MiB in all with 64 MiB a declared
sound (otherwise 64 MiB and 32 MiB); a zip in Worship Rig's catalogue may be 72 MiB, or 160 MiB with `"minRig": "2.8.0"` (§19.1).

**The user's own.** The user adds files with **Add sounds…** on your page in Settings › Plugins, or through
`sounds.import`. Rig copies each one, checks it, and tells the user about any it can't use. They are for your plugin only:
at most 100 files, 320 MiB a file and 1 GiB together. An update of the plugin keeps them; Remove deletes the copies.

**Calls:**

- **`sounds.list {}`** → `{sounds, used, quota, maxPlaying}`. Each of `sounds` is `{id, label, user, loop, duration, bytes,
  playing}`: `user` is `true` for the user's own (their `loop` is `true` from 10 seconds up). `missing: true` marks one whose
  file is gone. `used` and `quota` are bytes of the user's own.
- **`sounds.play {id, gain?, fade?, offset?, loop?, room?, pos?}`** → `{duration, loop}`. `gain` 0 to 1 (default 1, which plays the
  file 6 dB down); `fade` in, 0 to 30 s (default 2 for a loop, 0 for a one-shot); `offset` seconds into the file; `loop`
  instead of the sound's own; `room` 0 to 1, how much also goes to the song's Room; `pos` where it sits
  (API 1.4, §9.11). One id plays once at a time: a loop that is
  playing takes the new gain, room and fade and goes on, and a one-shot starts again.
  - `busy`: 6 of your sounds play already (12 over all plugins), the player played in the last 2 seconds (not with "Keep
    playing quietly while I play" on), or a Fade out is running.
  - `invalid`: no such id, a value out of range, an offset past the end. `failed`: the file is gone or changed, the audio is
    off, or this Rig can't play sounds.
- **`sounds.set {id, gain?, room?, fade?, pos?, secs?}`** → `{playing}`. Changes a playing sound over `fade` seconds (default 0.2);
  `pos` and `secs` move it (API 1.4, §9.11).
  `playing: false`: it wasn't playing, and nothing happened.
- **`sounds.stop {id?, fade?}`** → `null`. Fades out over `fade` seconds (default 2); without `id`, all of yours.
- **`sounds.import {}`** → `null` once Rig's file picker is open. Only within **2 seconds** of the user's own input on your panel
  (a `panel.input`) or in your window (a click or a key), and one input allows one picker; otherwise `refused`. `busy`: a picker is
  open. What they add comes as `sounds.changed`.
- **`sounds.remove {id}`** → `null`. One of the user's own: ask them first. `refused` for one of the package's.

**Events** (§10): **`sounds.changed {}`**: the list changed; ask for it again. **`sounds.ended {id, reason}`**: `end` (it
played to its end), `error` (its file couldn't be read) or `removed` (the user removed it). **`sounds.stopped {reason}`**: Rig
stopped all of yours. Your own `sounds.stop` sends nothing.

**Rig stops them itself**, and you can't change that:

- `player`: the player played a note. They fade out over 2 seconds. If the user turned on **"Keep playing quietly while I
  play"** for your plugin (the same switch as for notes), they go on at half their gain instead, until 4 seconds after the last
  note.
- `panic`: PANIC, at once. `fade`: a Fade out reached the end. `audio`: the audio restarted. `page`: Rig's window reloaded.
- Stop, Pause all, Disable, Remove, an update, a crash and Quit end them with the run (no event: the plugin is stopping).
- A song switch does **not** stop them.

**Loops needn't be perfect.** Rig overlaps a loop's last 3 seconds (a quarter of a short file) with its start, matched in
level, so a plain field recording has no seam; its period is that much shorter than the file. Every start, stop and gain change
is a ramp of at least 10 ms, so `fade: 0` doesn't click. All plugins' sounds together are held under −6 dBFS.

Files are read as they play, so a sound starts a moment after the call (about 0.1 s). Don't use one as a click track.

**Rates:** `sounds.play` and `.stop` together 4 a second, burst 12; `sounds.set` 20, burst 40; `sounds.list`, `.import` and
`.remove` together 2, burst 6 (§12). The Mac app only.

### 9.10 Songs of its own (API 1.4, Rig 2.5)

Needs the `songs` permission (integrations, `"api": "1.4"`, `"minRig": "2.5.0"`). A plugin describes a song, instruments and
settings, and Rig makes it in the user's library with the instruments that are there. The description is plain JSON, so a
mood can be a text file that sounds the same on another Mac. The songs are the plugin's own: it never sees, changes or
removes any other song, never puts one in a setlist and never selects one (that is the `selectSong` action).

- **`songs.make {name, song, force?}`** → `{id, created, missing}`.
  - `name`: 1 to 60 characters (Rig cleans it like other plugin text). A song of this name that **this plugin** made is
    replaced, and keeps its id and its setlists; otherwise a new song goes at the end of the library. A song of that name
    that isn't this plugin's → `busy`.
  - `missing`: `[{place, wanted, used?}]`, the places that didn't get their first wish. `place` is the index in `places`,
    `wanted` the first wish as you sent it, `used` `{id, name, kind, by}` what plays there instead, found by its `id`,
    `name` or `kind`. Without `used` nothing fitted: the place is empty and the others keep their numbers.
  - When no place can be filled: `{id: null, created: false, missing}`, and nothing is made or changed.
  - The user has changed the song → **`edited`**, and theirs stays. `force: true` replaces it all the same, only within 2 s
    of the user's own input on your panel or window, once per input (else `refused`): ask them, then send it.
  - Making the same song again changes nothing and shows nothing.
  - Rig tells the user what changed, with Undo. From Rig 2.8 what you do within 10 s is one message with one Undo ("Moods updated
    18 songs"), so you can renew all your songs after an update. With `force` each has its own.
- **`songs.list {}`** → `{songs: [{id, name, edited}], max}`: your own, in the library's order.
- **`songs.read {id}`** → `{id, name, edited, song}`: the song as it is now, the user's changes included, in the same format.
  Each place's `instrument` is one wish `{id, name, kind}`. You can send `song` back to `songs.make` as it is.
- **`songs.remove {id}`** → null. `edited`: the user has changed it. `busy`: it is on Perform now, or in a setlist you didn't
  make.
- **`instruments.find {name?, kind?, limit?}`** → `{instruments: [{id, name, kind, pack}], more}`. Every word of `name` has to
  be in the name (case and accents don't count); an exact name comes first, then names that start with it. `limit` 1 to 50
  (default 50); `more` when there were others. `pack` is `Worship Rig` for the built-in ones, else the library or folder
  the instrument came from.

**The song.** Only `places` is needed. A field Rig doesn't know, or one of the wrong type, is `invalid`. A number out of its
range is brought into it, as when a song file is imported.

| Field | What |
|---|---|
| `key` | A key name (`D`, `Bb`, `F#m`; default `C`): what the band hears and the hands play |
| `tempo` | 30 to 300, or null for none (the default) |
| `volume` | The song's master level, 0 to 2, 1 = 0 dB (default 0.501, −6 dB) |
| `notes` | Plain text, at most 2,000 characters |
| `halfMemory` | API 1.6. true: Rig keeps the song's samples at 16 bits instead of 32, at half the memory (false). The difference is the noise of a CD; no other song changes |
| `places` | 1 to 16 places, below |
| `fx` | `reverb {size, damp, predelay, level, lowCut, highCut}`, `delay {time, feedback, pingpong, tone, sync, level}`, `chorus {rate, depth, level}`, `lofi {amount, wow, flutter, crackle, bits, tone, saturation}`, `eq {low, mid, high}` (dB), `comp {amount}` |

A place:

| Field | What (default) |
|---|---|
| `instrument` | Needed: 1 to 8 wishes in order, below |
| `level` | 0 to 2, 1 = 0 dB (0.8) |
| `muted` | true or false; `level` is kept beside it (false) |
| `pan`, `width` | −1 to 1 (0); 0 to 1.5 (1, the instrument's own) |
| `octave`, `transpose` | −2 to 2; −12 to 12 semitones (0) |
| `range` | `[low, high]`, MIDI notes 0 to 127 (`[0, 127]`) |
| `reach` | API 1.6. `[low, high]`, whole keys 0 to 127: load only the samples these keys use (all of them). Count from the notes you send, before `octave` and `transpose`, over every key your music can be in. Any other key still plays, from the nearest sample there is; its own comes within a moment and stays |
| `velocity` | `soft`, `normal`, `hard`, `fixed`, `custom` (`normal`); `fixedVelocity` 1 to 127 (100) and `touch {shape, min, max, top}` go with the last two |
| `mono` | `off`, `lowest`, `highest` (`off`) |
| `sustain`, `pedalHold` | true or false (true); 2 to 30 s or `"natural"` |
| `attack`, `release` | A fade-in, 0 to 8 s (0; sampled instruments); 0.05 to 8 s (the instrument's own) |
| `sends` | `{reverb, delay, chorus}`, 0 to 1 (0) |
| `eq` | `low`, `high` (dB), `cutHz`, `hiCutHz`, and the bands `b1` to `b8` `{on, type, hz, db, q}`; also Rig's older rows `lowHz`, `mid1`, `mid1Hz`, `mid1Q`, `mid2`, `mid2Hz`, `mid2Q`, `highHz` |
| `params` | The instrument's own controls, `{key: number or true/false}`, by the keys `songs.read` shows. They belong to the first wish: with any other instrument, and for a key it doesn't have, they are dropped |
| `empty` | true: a place left empty on purpose, never `missing` (its `instrument` is ignored) |

**A wish** is `{id?, name?, kind?}` with at least one of them. Rig tries the first wish's `id`, then its `name`, then its
`kind`, then the next wish. `id` is what `instruments.find` answers (`synth:warm-pad`). `name` is the whole display name,
whatever its case and accents. `kind` is one of these words, which the `song` topic's `places[].kind` uses too:

`piano` `keys` `organ` `pad` `synth` `lead` `bells` `guitar` `bass` `strings` `choir` `wind` `plucked` `percussion` `drone`
`other`. (`wind`, `plucked`, for harp, koto, zither and their like, and `percussion` are new in Rig 2.5. Treat a word you
don't know as `other`.)

When several fit, Rig's built-in instruments come first, in Rig's own order, then the user's by name: the same library
gives the same answer every time. Name an instrument exactly and end the list with a kind, so the song plays everywhere.

**Whose changes count.** Anything the user changes in the song makes it `edited`, except what moves while playing: its key,
its tempo, its master volume and its drone. Those never block a replace, and a replace keeps each one the user has moved
(`force` sets key, tempo and volume back to yours). A song the user renames is still yours, and `edited`; one they
duplicate is theirs.

**What the format has no word for**: drones, charts, snapshots, wheels and pedals, outputs, keyboards, and anything that
names a file or an address. `songs.read` leaves them out.

- Rig shows each new, replaced or removed song with an **Undo** button. The song's ⋯ menu says which plugin made it, and the
  plugin's page in Settings lists its songs. Removing the plugin keeps them.
- **Errors:** `invalid`, `too-large` (over 16 places, 8 wishes, 64 `params` or 2,000 characters of notes; a 65th song; a full
  library), `busy`, `edited`, `refused`, `locked` (`songs.make` and `songs.remove` under Perform Lock; the others keep
  working), `failed` (the library is read-only, or the instruments aren't loaded yet), `no-permission`, `rate-limited`,
  `stopped`.
- **Rate:** `songs.make` and `songs.remove` together 2 a second, burst 4; `songs.list`, `songs.read` and `instruments.find`
  together 4 a second, burst 16 (§12).

### 9.11 Places round the listener (API 1.4, Rig 2.5)

Rig has a **Surround** setting: **Off** (the default), **Headphones** or **Speakers**, chosen by the user in Settings › Sound
and kept for each audio output. With it on, a plugin's own notes and sounds come from where the plugin says: on headphones,
from any side of the head; on two speakers, wider and deeper than the pair, and never behind. The player's own notes, the
drone and the click are never moved. Everything here needs `"api": "1.4"`.

**Send the same notes and places in every mode.** While Surround is Off a place changes nothing, so a plugin needs no second
arrangement; the song's own pan and effects apply as before. Rig stores the places meanwhile and uses them when the user
turns Surround on, also in the middle of a held note.

**A position** is `{az, el?, dist?, width?}`, used the same way everywhere:

| Field | Range | Default | Meaning |
|---|---|---|---|
| `az` | -180 to 180 | required | degrees round: 0 in front, 90 right, 180 behind, -90 left |
| `el` | -30 to 75 | 0 | degrees up |
| `dist` | `"near"`, `"middle"`, `"far"`, `"horizon"`, or 2 to 60 | `"middle"` | metres: 2.5, 6, 16, 45 |
| `width` | 0 to 120 | 16 | degrees between the sound's own left and right |

Distance takes away treble and adds room. It does not change the level: that stays yours (`vel`, `gain`, `play.level`).

**Notes** sit in a **spot**, a place with a name that belongs to the session:

- **`play.spots {spots, secs?}`** → `{spots}`, how many the session has. Adds or moves spots: `spots` is a list of 1 to 16
  `{id, az, el?, dist?, width?}`, `id` 1 to 32 characters of `a-z`, `0-9`, `_` and `-`, each once in a call. At most **16 a
  session** (`too-large` past it). With `secs` (**1 to 120**) a spot the session knows goes to its new place with everything
  that sounds in it, the short way round, never faster than **10 degrees a second**: Rig takes longer instead (and without `secs`,
  that long). A spot nothing sounds in jumps. The spots last as long as the session, song switches included.
  - `stopped` when no session is open; `failed` when this Rig can't place notes (no `caps.surround`).
- A `play.notes` event names its spot in **`spot`** (§9.5). An unknown one is `invalid`, for the whole call.
- Rig places **sampled** instruments. A synth, an organ or a drone sound plays where the song has it, and so does a place whose
  output isn't the main pair. When the same tone is held by two events that overlap, give both the same spot.

**Sounds** (§9.9) take a position themselves: **`pos`** in `sounds.play` and `sounds.set`, with `secs` (1 to 120) in `sounds.set`
for a slow move (without it, the shortest Rig allows). For a loop, `pos` may also be **`"around"`**: the recording comes
from all sides, for rain or a room. Four of these play at once at most (`busy`). A sound without `pos` stays as recorded.

**The mode and the switch:**

- `play.start`'s `caps` gain `surround: {mode, spots: 16}`, `mode` one of `off`, `headphones`, `speakers`. No field: this Rig
  can't place anything (the iPad app). `sounds.list` answers `surround: {mode}` too, for a plugin without `play`.
- **`surround.changed {mode}`** (§10): the mode that plays changed: the user chose another, the audio output changed, or Mono
  output came on (which turns it off).
- **`{type: "surround"}`** in a panel (§9.6) is Rig's own switch. Rig draws it, keeps it right and handles it: the plugin gets
  no `panel.input`, only `surround.changed`.
- **`surround.set {mode}`** → `{mode}`, the mode that plays now. For a switch in your own window. It is the user's setting, so
  it works only within **2 seconds** of their own input on your panel or in your window, once per input; otherwise `refused`. It
  needs `play` or `sounds`.

**Rates:** `play.spots` 4 a second, burst 8; `surround.set` 2, burst 4 (§12). The Mac app only.

### 9.12 Sampled sounds that come with the plugin (API 1.6, Rig 2.8)

A plugin that plays sampled instruments of its own (through `songs.make`) can bring them. The manifest's `soundPack` names one
folder of samples. When the user turns the plugin on, the permission sheet says what comes along and how big it is; Rig then
downloads the folder, checks it and puts it in **My Samples**, and the plugin's songs find the instruments at once.

```json
"soundPack": {
  "name": "Moods sounds", "version": "1.2.0",
  "files": "<digest of its files>", "bytes": 161447702,
  "earlier": ["<digest of 1.1.0>", "<digest of 1.0.0>"],
  "url": "https://github.com/example/moods/releases/download/v1.2.0/Moods-sounds-1.2.0.zip",
  "sha256": "<hex>", "size": 154784416
}
```

| Field | |
|---|---|
| `name` | The folder's name in My Samples, 2–64 of `A–Z a–z 0–9`, space, `_ . -`. Keep it from version to version |
| `version` | The sounds' own version. Raise it only when a file of theirs changes |
| `files` | Their digest: SHA-256 of the canonical JSON (§16) of `{path: SHA-256}` for every file, dot files left out. Rig knows the folder by it, whoever put it there, and never downloads what is there already |
| `bytes` | All files together, at most 640 MiB |
| `earlier` | The digests of the versions you published before, at most 64. A folder that is one of them is brought up to date. Any other folder of that name is the user's: Rig leaves it alone and says so |
| `url`, `sha256`, `size` | The zip, a release asset on GitHub (Rig downloads from nowhere else), at most 512 MiB. All three or none. Without them, or in an unsigned plugin, the sounds come only from a folder called `name` beside the plugin's own when it is added from a folder |

**The zip** holds one folder, `name`, with a `manifest.json` that lists the instruments (as a `samples` item's: permissions.md) and
their recordings: `.wav .flac .m4a .aac .mp3 .caf .aif .aiff`, and `.json .md .txt`. No program, no link, no `songs` folder
and no `pack.json` (make songs with `songs.make`). At most 4000 files, 64 MiB each. `rigp sounds pack` makes the zip and
prints the block; `rigp sounds check <plugin> <folder | zip>` compares the two. Don't write the plugin's version, a date or
anything else that changes with each release into the folder: that is a new version, and everybody downloads it again.

**What the plugin sees.** `welcome.soundPack`, and `soundPack.changed` with the same `{state, version}` when it changes.
`version` is the one your manifest names.

| `state` | |
|---|---|
| `ready` | They are in My Samples |
| `getting` | They are on their way |
| `missing` | They aren't there: the user went without them, deleted them, or they couldn't be downloaded |
| `old` | An earlier version is there. The new one comes by itself, or on the plugin's page in Settings |
| `changed` | The user has changed the folder, or has one of their own by that name. Rig won't touch it |

- **`soundPack.get {}`** → `{state}`, the state after it. Fetches the sounds, as **Get its sounds** on your page in Settings does: the
  same download, checks and progress there. For a button of your own beside "some sounds are missing". Only within **2 seconds** of the
  user's own input on your panel or in your window, once per input; otherwise `refused` (a press on a phone doesn't count). It is also the
  yes of a user who went without them before. One download at a time: a second press changes nothing. `changed`: the user's folder stays
  as it is. `soundPack.changed` says how it went. `invalid`: the manifest has no `soundPack`.

Work in every state: say in your panel which sounds are missing, and let the rest play. `instruments.changed` (`{}`; needs the
`songs` permission) comes whenever My Samples was read again, for whatever reason: look for what you missed
(`instruments.find`) and make your songs again then.

**Updates.** With **Update automatically** on, a new version of the plugin and its sounds go in at the same quiet moment; the
sounds are only downloaded when `files` changed. If they can't be downloaded the plugin updates by itself, and Rig tries again
with its next check. The new folder takes the old one's place in one step, so there is never half of one.
**When the plugin is removed** Rig asks once whether its sounds go to the Trash too, and names the songs that use them.

### 9.13 The notes the player plays (API 1.7, Rig 2.9)

Needs the `keys` permission, `"api": "1.7"` and `"minRig": "2.9.0"`, and never `net` in the same manifest: Rig refuses it. Older Rigs refuse the plugin
with "needs plugin API 1.7".

- **`keys.listen {on}`** → `{listening, now}`. Rig notes nothing while nobody listens, and shows the user who does. Listen only while you need it.
- **Event `keys.notes {now, playing, notes: [{note, vel, at, dur}]}`**: the player's notes that are over, at most one bundle a second, 64 notes in one, and
  no note sooner than a second after it was struck. `note` as pressed (as in `play.notes`), `vel` as played, `at` and `now` in seconds since you began to
  listen, `dur` as long as its key or the sustain pedal held it. `playing: false`: nothing is held, and all has been told.
- No pedal, controller, keyboard name, audio, and no plugin's notes.
- **Event `keys.forget {reason}`** (`panic`, `song`, `audio`, `page`): Rig has forgotten what it heard. Forget it too, and what you made of it. After
  `page`, call `keys.listen` again.
- What you heard belongs to the player: keep it in memory only. No storage, no log, no status text; show in your panel that you listen, with a way to forget.

### 9.14 A sound pack by itself (API 1.7, Rig 2.9)

Sampled instruments without a plugin. Settings › Sounds & Samples lists them under **More sounds**: a name, a line, a size and
**Get**; then **Installed**, with **Remove**. The Mac app only. A sound pack is a signed plugin of kind `content` that has a `soundPack`
and nothing else: no `content` block, no code, no permissions, `"permissions": {}`.

```json
{
  "api": "1.7", "id": "com.example.grand", "name": "Concert Grand", "version": "1.0.0", "kind": "content", "minRig": "2.9.0",
  "author": "Example", "license": "CC-BY-4.0", "description": "A concert grand in ten layers.", "permissions": {},
  "soundPack": { "name": "Concert Grand", "version": "1.0.0", "files": "<digest>", "bytes": 112415000,
    "url": "https://github.com/example/grand/releases/download/v1.0.0/Concert-Grand-1.0.0.zip", "sha256": "<hex>", "size": 112503861 }
}
```

- `soundPack` is §9.12's, with `url`, `sha256` and `size` required. `rigp sounds pack` makes the zip and the block. The package itself
  holds the manifest, and a licence or credits if you like; `rigp sign` and `rigp pack` as for any plugin.
- `description` is the row's line. `author` and `license` show once it is installed: credit the recordings here and in the folder.
- **Get** is the user's yes. Updates, a folder the user changed, a withdrawn version and Remove (to the Trash, with the songs that use it
  named) are §9.12's and §19's.
- It comes only from the catalogue, in its own list (§19.3), and never shows in Settings › Plugins.
- **Two sizes** are two sound packs, each with its own `id` and folder, and instruments with ids of their own. `group` and `label` in the
  catalogue make them one row with a choice.

## 10. Events

### 10.1 Event index

| Event | Data | When |
|---|---|---|
| `settings.changed` | the whole new settings object | The user saved new settings |
| `system.sleep` | none | The Mac is going to sleep |
| `system.wake` | none | The Mac woke; reconnect anything you hold open |
| `stop.warning` | `{reason}` | Rig will stop the plugin soon if this goes on (e.g. `rate-limited`, `idle`) |
| `panel.input` | `{id, value?}` | The user used a control in your panel (API 1.1, §9.6) |
| `panel.shown` | `{shown}` | Your panel was shown or hidden; also once at the start of each run (API 1.1) |
| `net.ws.message` | `{sock, text}` | A WebSocket message arrived (integrations) |
| `net.ws.closed` | `{sock}` | A WebSocket closed (integrations) |
| `play.stopped` | `{reason}` | Rig ended your play session and released its notes: `player`, `panic`, `fade` (Rig 2.3), `audio`, `page` (API 1.1, §9.5). From Rig 2.4 `panic`, `fade` and `page` come without an open session too, once you have had one in this run |
| `play.released` | `{reason}` | Rig released your notes and the session goes on: `song` (API 1.1) |
| `play.player` | `{playing}` | The player started or stopped playing, with "Keep playing quietly while I play" on (API 1.1) |
| `window.opened` | none | Your window's page has loaded (API 1.2, §9.8) |
| `window.closed` | `{reason}` | Your window closed: `user`, `plugin`, `failed`, `crash` (API 1.2) |
| `window.message` | `{data}` | Your window's page sent something (API 1.2) |
| `sounds.changed` | none | The list of sounds changed (API 1.2, §9.9) |
| `sounds.ended` | `{id, reason}` | One of your sounds ended by itself: `end`, `error`, `removed` (API 1.2) |
| `sounds.stopped` | `{reason}` | Rig stopped all your sounds: `player`, `panic`, `fade`, `audio`, `page` (API 1.2) |
| `surround.changed` | `{mode}` | How placed music plays changed: `off`, `headphones`, `speakers` (API 1.4, §9.11); for a plugin with `play` or `sounds` |
| `soundPack.changed` | `{state, version}` | The sounds that come with your plugin arrived, went or were changed (API 1.6, §9.12) |
| `instruments.changed` | none | My Samples was read again: there may be other instruments (API 1.6, §9.12); for a plugin with `songs` |
| `keys.notes` | `{now, playing, notes}` | Notes of the player's own that are over, while you listen (API 1.7, §9.13) |
| `keys.forget` | `{reason}` | Rig has forgotten what it heard: `panic`, `song`, `audio`, `page` (API 1.7, §9.13) |
| `state.<topic>` | the topic's new value | A subscribed topic changed (integrations): `state.song`, `state.setlist`, `state.snapshot`, `state.transport`, `state.lock`, `state.library.index`, `state.library.charts` |

`state.*` events are sent at once, coalesced to at most 20 a second per topic.

Rig 2.0 sends `settings.changed` only: `system.sleep`, `system.wake` and `stop.warning` are in 1.0 but not sent yet,
and the rest belong to integrations (2.1).

The schema's event-name enum is **1.0's set**. Later minors add events; a plugin (and the SDK) ignores names it
doesn't know rather than validating them.

## 11. Errors

A failed call's result carries `error: {code, message}`. `message` is for people; branch on `code`.

### 11.1 Error codes

| Code | Meaning |
|---|---|
| `invalid` | The message or its arguments are malformed |
| `locked` | Rig is locked and this isn't allowed under the lock |
| `mac-only` | Only the person at the Mac can do this |
| `rate-limited` | Over a rate limit (§12) |
| `too-large` | Over a size limit: a message, a chunk, storage, `quotaGB`, the disk floor, the file count |
| `failed` | It went wrong for another reason; see `message`. A commit refused because something of that name is already there says so with a `message` that starts `exists` |
| `no-permission` | The manifest doesn't ask for this, or the user revoked it |
| `unknown-method` | No such method, or not for this kind |
| `scope` | A handle or path outside what was granted or staged: a path where a handle goes, a handle that is gone, a staging path that isn't one, another call's `out`, an unknown or foreign cursor |
| `busy` | Already doing something that can't overlap, or too many waiting (256 calls, 8 writes, 16 conversions) |
| `cancelled` | Cancelled (by `importer.cancel`, `convert.cancel`, or the caller) |
| `timeout` | Took too long |
| `api-version` | The other side speaks a different API version |
| `stopped` | The plugin is stopping: Rig has sent `stop`, so the call won't run (`storage.get`/`storage.set` still do, §6) |
| `refused` | Only the user can start this: `window.open` or `sounds.import` without their input just before (API 1.2, §9.8, §9.9), `surround.set` (API 1.4, §9.11), `soundPack.get` (API 1.6, §9.12), or `songs.make` with `force` (API 1.4, §9.10); also removing a sound that came with the plugin |
| `edited` | The user has changed the song this plugin made, so it stays as it is (API 1.4, §9.10) |

This is 1.0's set, 1.2's `refused` and 1.4's `edited`: later minors may add codes, so treat one you don't know as `failed`. The SDK rejects with a
`RigError` whose `code` is one of these (an unknown code becomes `failed`).

## 12. Rate limits

| What | Limit |
|---|---|
| All messages from one plugin | 100 a second, burst 200 |
| A message | 64 KiB (an `out.write` call: plus one chunk) |
| Calls waiting for an answer | 256 per plugin (`busy` past it) |
| `progress` | 10 a second; extra ones are dropped without an answer |
| `log` | 20 a second, burst 20; `text` ≤ 2048 characters |
| `status` | `text` ≤ 80 characters |
| `ui.notify` | 1 per 10 s (burst 1) |
| `storage` | 10 a second, burst 20; 256 KB in all |
| `panel.set` (API 1.1) | 2 a second, burst 4; at most 48 items (§9.6) |
| `panel.update` (API 1.1) | 20 a second, burst 40 |
| `settings.set` (API 1.1) | 4 a second, burst 8 |
| `fs` (importers) | 1 MiB `out.write` chunks, 8 waiting; `fs.open` streams: 4 running and 4 waiting, 8 across plugins, 40 new a second (burst 80), 16 MiB a response (§9.3) |
| `convert` (importers) | 2 running and 16 waiting a run, 120 s each |
| `play.notes` (API 1.1) | 4 a second, burst 8; each call 1–64 events (§9.5 has the note caps) |
| `play.start`, `play.stop` (API 1.1) | 2 a second, burst 4 (together) |
| `play.level` (API 1.3) | 2 a second, burst 4 |
| `play.spots` (API 1.4) | 4 a second, burst 8; 1–16 spots a call, 16 a session (§9.11) |
| `surround.set` (API 1.4) | 2 a second, burst 4; only just after the user's own input |
| `soundPack.get` (API 1.6) | as `sounds.list`; only just after the user's own input |
| An importer run | `quotaGB` bytes, 2000 files (folders and conversions count), the 25 GB free-disk floor, a 10-minute scan, an hour per `importer.import` call, 600 s idle |
| `rig.act` (integrations) | 10 a second; PANIC its own 5 a second; heavy library operations 2 a second, burst 4 |
| `rig.get` (integrations) | 2 a second |
| `net.ws` (integrations) | 4 sockets, 50 messages a second; each message must fit in a 64 KiB message |
| `net.http` (integrations) | 1 a second, 30 a minute, 15 s each |
| `setlist.set` + `setlist.undo` (API 1.1) | 1 a second, burst 3, together |
| `window.send` (API 1.2) | 60 a second, burst 120; at most 120 messages or 4 MiB waiting for the window's page (`busy`) |
| `window.open` + `window.close` (API 1.2) | 2 a second, burst 4, together |
| The window page's `send` (API 1.2) | 60 a second, burst 120; more is dropped |
| `sounds.play` + `sounds.stop` (API 1.2) | 4 a second, burst 12, together; 6 sounds at once (`busy`) |
| `sounds.set` (API 1.2) | 20 a second, burst 40 |
| `sounds.list` + `sounds.import` + `sounds.remove` (API 1.2) | 2 a second, burst 6, together |
| `songs.make` + `songs.remove` (API 1.4) | 2 a second, burst 4, together; 64 songs a plugin |
| `songs.list` + `songs.read` + `instruments.find` (API 1.4) | 4 a second, burst 16, together |
| Your page's own requests (`rig-plugin://`) | the first request for each file, and for `/`, free; others 20 a second, burst 100; 2 file reads at once (§12.1) |

Anything over a limit answers `rate-limited` (or `too-large` for sizes).

**How a rate is measured: a token bucket.** Each "N a second, burst B" limit is a bucket of capacity B that starts
full and refills continuously at N tokens a second, never above B. A message (or call) takes one token; with less
than one token left it is over the limit. In code (`TokenBucket` in the SDK):

```js
refill: tokens = min(B, tokens + elapsedSeconds * N)
take:   refill(); if (tokens < 1) over the limit; else tokens -= 1
wait:   refill(); tokens >= 1 ? 0 : ceil((1 - tokens) / N seconds)
```

A limit written without a burst ("10 a second") has a burst equal to its rate. `ui.notify` is a bucket of 1 refilled
at 0.1 a second. Rig keeps one bucket per plugin per row, and all messages also count toward the first row.

**What the SDK does** (so a plugin using it never hits Rig's buckets):

- It paces **all** messages through its own bucket of 90 a second, burst 180, 10 % under Rig's, so delivery jitter
  can't tip it over. It queues rather than drops; `result`, `pong` and `bye` go to the front of the queue. Sizes are
  checked before queueing (`too-large` at once).
- The queue holds at most 1000 messages and 32 MiB of text. Past either, `call()` rejects with `busy` and a status or
  log line is dropped; `result`, `pong` and `bye` are never refused. A call's timeout counts from the call, queueing
  included, and a call that times out or is cancelled while still queued is taken out of the queue and never sent
  (so a retried `out.write {append: true}` can't land twice). On `stop`, everything queued except answers is dropped.
- `log`: a 20 a second, burst 20 bucket; extra lines are dropped and counted in `droppedLogs`.
- `ui.notify`: a bucket of 1 refilled at 0.1 a second; a second toast within 10 s is refused locally with
  `rate-limited`, without a message.
- `progress`: coalesced to at most 10 a second, merging items by `key`; an item's fields other than `key`, `name`,
  `state`, `done` and `total` are dropped.
- `storage.get` and `storage.set`: a bucket of 9 a second, burst 18 (Rig's is 10, burst 20). A call past it isn't
  refused: it waits its turn, in call order, and is sent when the bucket allows (still while stopping, so an `onStop`
  handler can save many keys). Its timeout starts when it is sent.
- `panel.set`, `panel.update` and `settings.set` (API 1.1): buckets of 1.8 a second, burst 3; 18 a second, burst 36;
  and 3.6 a second, burst 7 (Rig's are 2, burst 4; 20, burst 40; 4, burst 8). A call past one waits its turn the same
  way. `rig.panel` also checks the items before sending (§9.6), and `rig.setSettings` the shape of `values`, so a
  mistake fails at once, without a message. (The SDK can't check values against their fields: it doesn't see the
  manifest. Rig does.)
- `window.send` (API 1.2): a bucket of 54 a second, burst 108. Past it, or with no window open, `rig.window.send` rejects
  at once without a message (`rate-limited`, `failed`): a late frame is no use.
- `sounds.*` (API 1.2): three buckets at 90 % of Rig's; a call past one waits its turn, in order.
- `songs.*` and `instruments.find` (API 1.4): two buckets at 90 % of Rig's, the same way.
- `rig.act`, `rig.get`, `net.*` (integrations, 2.1) are not paced by the SDK yet beyond the 90 a second; Rig answers
  `rate-limited`. (PL7 decides.)

### 12.1 Your page's own requests

The page fetches and imports its files from its own origin, `rig-plugin://<id>/`. Rig limits these requests per
plugin page:

- **First loads are free.** The first request for each file in your package's file list (`SIGNATURE.json` `files`, or
  the list Rig makes at install for an unsigned plugin), and the first request for the page itself (`/`), take no
  token. So a module graph can load every file once, all at the same time, however many modules it has.
- **Everything else takes a token** from a bucket of **20 a second, burst 100**: a second request for the same file,
  a request the page's cache answers, a path that isn't in the list, another method than `GET`, or another host.
- **At most 2 file reads run at once.** Up to (number of listed files + 100) more wait their turn; past that, a
  request is refused like one over the bucket.
- **Over the bucket**, Rig answers **HTTP 503**. Each 503 counts as a rate-limited event: 100 of them in a minute and
  the plugin is suspended for the session (the table below).

So: load each module once, and don't poll your own files. An entry that imports hundreds of modules is fine; fetching
the same files again in a loop is not. Keep data you need again in memory, or in `storage`.

Rig also watches for misbehaviour:

| What happens | What Rig does |
|---|---|
| Over 64 KiB, bad JSON, an unknown or wrong-direction `t`, a repeated call id, or a `result` for an unknown or answered id | Refused (`invalid`); 20 in a minute and the plugin is stopped |
| A call it has no permission for | `no-permission`, logged; 20 in a minute and it is stopped (it is probing) |
| Over a rate limit (including an HTTP 503 for the page's own requests, §12.1) | `rate-limited`; 100 in a minute and it is suspended for the session, with a notice |

## 13. Permissions

At install, Rig shows the permissions you declare in plain words and **grants nothing more**. All checks run in Rig,
never in your page. Details and the install-sheet wording are in [`permissions.md`](permissions.md).

- **An approval is for exactly what the sheet showed.** An update that asks for nothing new installs quietly, and the
  approval shrinks to what it now asks for, so a later version asking again for something dropped shows the sheet.
  An update that asks for more shows a sheet of only the new permissions. An update that changes `kind` shows the
  full sheet.
- **Disable** stops the plugin and keeps its approval; **Remove** drops it. There is no way to take back one
  permission alone in 1.0. A `read` pick can be forgotten on its own (§9.3).

| Permission | Kind | Form |
|---|---|---|
| `read` | importer | `[{pick: "file" \| "folder", label, types: [".ext", …]}]`: what the user is asked to pick |
| `write` | importer | any of `"samples"`, `"pads"`, `"patches"` |
| `convert` | importer | `true` |
| `quotaGB` | importer | a number, more than 0 and at most 60 (default 2): bytes per run |
| `read` | integration | topics: `song`, `setlist`, `snapshot`, `transport`, `lock`, `library.index`, `library.charts` |
| `actions` | integration | names from the grantable list in [`permissions.md`](permissions.md#actions) (24 names) |
| `net` | integration | `[{proto, host, port, scope: "lan" \| "internet"}]` |
| `exports` | integration | `[{name, label}]`: actions the user can bind to a pedal or MIDI Learn |
| `panel` | importer, integration | `true`: a tab in Perform's sidebar, with a `panel` block (API 1.1, Rig 2.2; §9.6) |
| `notify` | importer, integration | `true`: toasts through `ui.notify` |
| `play` | integration | `true`: play notes on the user's instruments within Rig's caps (API 1.1, Rig 2.2; §9.5) |
| `setlist` | integration (API 1.1) | `true`: build setlists from library songs and set their keys (§9.7) |
| `window` | integration (API 1.2) | `true`: a window of its own, with a `window` block (§9.8) |
| `sounds` | integration (API 1.2) | `true`: play recordings, its own (the `sounds` list) and ones the user adds (§9.9) |
| `songs` | integration (API 1.4) | `true`: make songs of its own in the library, and see which instruments there are (§9.10) |
| `keys` | integration (API 1.7) | `true`: hear the notes the player plays, while it listens (§9.13). Not together with `net` |

**Never grantable**, by any plugin: editing the library, songs or settings (including the remote actions that do), but for
the setlists and songs of its own that `setlist` and `songs` give it;
anything only the person at the Mac may do; installing executable files; listening sockets or new processes; loopback
or the Mac's own addresses over `net`, except a `lan` entry's declared port that isn't Rig's own (Rig 2.1;
[`permissions.md`](permissions.md#net)); Rig's own window or data; paths outside a granted handle; remote pairing,
tokens and trust.

- **Source stamping.** Everything Rig does for a plugin is marked `by: "plugin:<id>"`, taken from the view the message
  arrived on. A plugin can't claim another source or tier (§8.1).
- **Perform Lock** (integrations, 2.1). Under the lock, a plugin's declared `actions` keep working, as does Pause all;
  anything else the lock blocks answers `locked`.

## 14. Versioning

- `api` is `MAJOR.MINOR`. A Rig supports one major and every minor up to its own. A plugin that needs a newer minor
  is refused at install ("Needs Worship Rig x.y").
- Additions (a method, an optional field, an event, an error code) bump the minor. Removals and changes bump the
  major, and Rig keeps the old major working for about a year.
- **1.1** (Rig 2.2) adds the `panel` permission and manifest block, `panel.set` / `panel.update` and the `panel.*`
  events. A manifest that asks for `panel` must say `"api": "1.1"` (Rig refuses `panel` in a 1.0 manifest) and should
  say `"minRig": "2.2.0"` (`rigp validate` requires it). With the SDK, pass `api: '1.1'` to `createPlugin()`.
- `rig.info` lists the methods the host has, so you can check before you call something new.
- **1.1** (Rig 2.2) adds the `play` permission, `play.start` / `play.notes` / `play.stop` and the `play.*` events.
  A manifest that asks for `play` must say `"api": "1.1"` (Rig refuses `play` in a 1.0 manifest) and should say
  `"minRig": "2.2.0"` (`rigp validate` requires it). With the SDK, pass `api: '1.1'` to `new RigPlugin()`.
- **1.2** (Rig 2.3) adds the `window` permission and manifest block, `window.open` / `window.close` / `window.send`, the
  `window.*` events and the error code `refused`; and the `sounds` permission and manifest list, the six `sounds.*` methods
  and the `sounds.*` events (the same rules as for `window` below). A manifest that asks for `window` must say `"api": "1.2"` (Rig refuses
  `window` in an older one) and should say `"minRig": "2.3.0"` (`rigp validate` requires it). With the SDK, pass
  `api: '1.2'` to `createPlugin()`.
- **1.3** (Rig 2.4) adds `fade` to `play.notes` events (§9.5) and `play.level`; `play.start`'s `caps` gain
  `fadeMax`, `level` and `levelMax`. A plugin that uses them must say `"api": "1.3"` and `"minRig": "2.4.0"` (`rigp validate` requires the two together). With the SDK, pass
  `api: '1.3'` to `createPlugin()`.
- **1.4** (Rig 2.5) adds the `songs` permission, `songs.make` / `.list` / `.read` / `.remove`, `instruments.find`, the error
  code `edited`, and three words for a place's `kind`: `wind`, `plucked`, `percussion`. A manifest that asks for `songs`
  must say `"api": "1.4"` (Rig refuses it in an older one) and `"minRig": "2.5.0"` (`rigp validate` requires the two
  together). With the SDK, pass `api: '1.4'` to `createPlugin()`.
- **1.4** (Rig 2.5) adds `play.spots`, `surround.set`, `surround.changed`, the panel item `surround`, `spot` in `play.notes` events,
  `pos` and `secs` in `sounds.play` / `sounds.set`, and `surround` in `play.start`'s `caps` and in `sounds.list` (§9.11). A plugin that
  uses any of them must say `"api": "1.4"` and `"minRig": "2.5.0"` (`rigp validate` requires the two together). With the SDK, pass
  `api: '1.4'` to `createPlugin()`. No new permission: a place only affects what the plugin may already play.
- **1.5** (Rig 2.6) adds `mini` on a panel's items (§9.6). A plugin that sends it must say `"api": "1.5"` (Rig refuses it from an
  older one) and `"minRig": "2.6.0"` (`rigp validate` requires the two together). With the SDK, pass `api: '1.5'` to
  `createPlugin()`. Without it a plugin has a card on Rig 2.6 all the same.
- **1.6** (Rig 2.8) adds `soundPack`, sampled sounds that come with the plugin (§9.12), takes 320 `sounds` (§9.9) and 48 options in a panel's choice (§9.6), and adds `halfMemory` and `reach` to
  a song a plugin makes (§9.10). A plugin that uses any of them must say `"api": "1.6"` (Rig refuses it from an older one)
  and `"minRig": "2.8.0"` (`rigp validate` requires the two together). With the SDK, pass `api: '1.6'` to `createPlugin()`.
- **1.7** (Rig 2.9) adds the `keys` permission (§9.13), `away` and `room` for `play` (§9.5), and a sound pack by itself (§9.14). It must
  say `"api": "1.7"` and `"minRig": "2.9.0"` (`rigp validate` requires the two together).
- Be a tolerant reader: ignore fields, events, error codes and `stop` reasons you don't know. The schemas' event and
  error enums are 1.0's set; don't enforce them on what you receive.

## 15. The developer switch

In Rig 2.0 every plugin runs behind a hidden **developer switch**:

```sh
defaults write com.ryanmye.worshiprig.native RigPluginDeveloper -bool true    # then relaunch Rig
```

With it on, Rig shows Settings › Plugins, **Install from folder…**, an **Unsigned** badge, **Reload** and the Web
Inspector for plugin views. It is for people writing or testing plugins.

- An unsigned plugin gets **the same sandbox, permission sheet and limits** as a signed one. The sheet adds "Not
  signed: nobody has reviewed this plugin."
- Switching it off stops every plugin and loads none, and keeps them on disk. Each plugin's Enabled setting is kept
  across an off and on.
- `defaults write com.ryanmye.worshiprig.native RigPluginsOff -bool true`, or holding ⌥ at launch, starts no plugin
  by itself.
- **From Rig 2.1** Settings › Plugins shows for everyone. Its **Available** list installs plugins from the signed
  catalogue (§19), and only those a pinned key signed (§16). **Install from folder…** (unsigned) stays behind the
  developer switch.
- **From Rig 2.1.1** anyone can add a plugin from a folder: Settings › Plugins › **Add a plugin from a folder** ›
  **Choose folder…**, with **Update from folder** in place of Reload. Rig warns that plugins from a folder aren't
  checked by it, and the permission sheet adds "Added from a folder: not checked by Worship Rig. Only add plugins you
  trust." An allowed folder plugin runs with the switch off. The switch now only turns on the Web Inspector. A
  `com.ryanmye.*` id still installs only with Ryan's signature (§16), and a folder install and a catalogue install of
  the same `id` never replace each other: remove one before adding the other.

## 16. Signing (from Rig 2.1)

Signed plugins carry `SIGNATURE.json` beside the manifest. It is outside the manifest because the manifest is one of
the signed files:

```json
{ "alg": "ed25519", "keyId": "rig-2026-a", "files": { "manifest.json": "<sha256 hex>", "main.js": "<sha256 hex>" },
  "sig": "<base64 Ed25519 signature over the canonical JSON of {id, version, files}>" }
```

- `alg` is always `"ed25519"`. `keyId` names the key that signed it.
- `files` lists every file of the plugin except `SIGNATURE.json` itself, with its SHA-256 in lowercase hex. Rig
  refuses a plugin with unlisted files (dot files included), and checks each file's hash again every time it serves
  it. In 2.0, unsigned, Rig serves only the files it found at install (§3), which follow the same name rules.
- `sig` is the Ed25519 signature (64 bytes, standard base64 with padding) over the UTF-8 bytes of the canonical JSON
  of `{"id": …, "version": …, "files": {…}}`, with `id` and `version` exactly as `manifest.json` gives them.
- **Canonical JSON:** object keys sorted at every level by UTF-16 code unit (for the ASCII keys these formats hold,
  plain byte order), no whitespace, arrays in their order, then UTF-8. Strings are written as JavaScript's
  `JSON.stringify` writes them: `"` and `\` escaped, `\b \f \n \r \t` for those controls, `\u00xx` (lowercase hex)
  for the other characters below U+0020, everything else as is: `/` is not escaped, and neither is non-ASCII text.
  Numbers are integers only. `test/vectors/` has cases to test another implementation against.
- **Keys.** Rig pins two Ed25519 public keys (raw 32 bytes, base64):

  | keyId | public key | use |
  | --- | --- | --- |
  | `rig-2026-a` | `x9wp6s0lHl/J1zwWHTNXeSqA3TgPe0kUqlxhe27xA0I=` | signs |
  | `rig-2026-b` | `p58rGfwuQ66QXeuowsLkQCEdBRIaQNdcYkEHfP9DPJQ=` | offline spare |

  A plugin signed by any other key does not install from the catalogue. Changing the pinned set takes a Rig
  release.
- **Who signs.** The project owner signs releases locally, with `rigp sign <dir> --key <private.pem>`; the private keys
  are never in a repository or a CI secret. `rigp sign` refuses a key whose public half isn't the pinned key it names,
  and refuses dot files, symlinks and the names §3 refuses. `rigp verify` checks every hash and the signature against
  the pinned keys, for a folder or a zip.
- A plugin zip holds the plugin's files at its root, `SIGNATURE.json` included (`rigp pack` on a signed folder).

## 17. Names and "official"

- Your plugin may say it is **"for Worship Rig"**. It may not use the Worship Rig name otherwise, or claim to be
  official, endorsed or reviewed.
- Use your own reverse-DNS `id`. `com.ryanmye.*` is reserved for Ryan's plugins. Rig 2.0 doesn't enforce this (only
  the developer switch runs plugins, and `rigp validate` warns); from 2.1, a `com.ryanmye.*` plugin installs only if
  Ryan's key signed it.
- **Official** means: the source is public in its own repository, it passed review, Ryan's key signed it, and the
  catalogue (§19) lists it.
  Official plugins extract no protected or paid content, and send no data off the local network unless they declare
  it and the review accepts it.
- You may license your plugin however you like. The SDK, schemas and this spec are MIT.

## 18. Tools

- **SDK:** `sdk/js/rig-plugin.js`, one ES module with no dependencies. `createPlugin({id, version})`, then
  `handle()`, `on()`, `onStop()`, then `await start()`; `call()`, `status()`, `progress()`, `log()`, `settings`,
  `storage`; `cleanText()` and `TokenBucket` are exported too. Before sending it checks each message's UTF-8 size
  (`too-large`), refuses calls before `welcome` (`invalid`) and host → plugin methods (`unknown-method`), and paces as
  §12 describes. It ignores host calls with a bad or repeated id and results it isn't waiting for. One page holds one
  plugin: a second `webkitChannel()` throws `busy`, and `window.__rigPlugin` can't be overwritten.
- **`rigp`** (Node 22, no dependencies): `node tools/rigp.mjs validate <dir>` checks the manifest against the schema,
  the rules a schema can't hold (unique keys, defaults in range, `$setting:` references, the 16 KiB settings cap,
  `net` hosts against their scope), and the files (names per §3; `__MACOSX` and case clashes refused, dot files
  warned about). `pack <dir>` writes a deterministic zip (stored, dated 1980, mode 0644, sorted), prints its SHA-256
  and size, and leaves dot files out, as a folder install skips them. `verify <dir | zip>` checks `SIGNATURE.json`'s
  hashes and signature and refuses any unlisted file, dot files included (§16). `sign`, `catalogue` and `keygen`
  are for releases (§16, §19), `sounds` for the sampled sounds that come with a plugin (§9.12); `README.md` has the commands.
- The SDK also keeps to Rig's limits where breaking them would cost the plugin: it paces `storage` under Rig's bucket
  and sends only the five `progress` item fields Rig accepts (§12).

## 19. The catalogue (from Rig 2.1)

Rig's **Available** list comes from one signed file, `https://ryanmye.github.io/worship-rig/plugins/index.json`,
fetched by the daily update check:

```json
{ "seq": 7, "generated": "2026-12-19T12:00:00.000Z", "keyId": "rig-2026-a",
  "plugins": [
    { "id": "com.ryanmye.setflow", "name": "SetFlow", "version": "1.0.0", "minRig": "2.1.0",
      "description": "…", "kind": "integration",
      "zip": { "url": "https://github.com/ryanmye/worship-rig-setflow/releases/download/v1.0.0/com.ryanmye.setflow-1.0.0.zip",
               "sha256": "<hex>", "size": 41234 },
      "permissionsSummary": ["Sees the current song, …"] } ],
  "revoked": [ { "id": "com.example.bad", "versions": ["1.0.0"] } ],
  "sig": "<base64 Ed25519 over the canonical JSON of this object without sig>" }
```

- `sig` covers the canonical JSON (§16) of the whole object with `sig` removed, unknown fields included. `keyId` is a
  pinned key.
- `seq` only goes up. Rig keeps the highest `seq` it has accepted and ignores a catalogue with a lower one, so an old
  signed file can't be replayed to hide a revocation.
- `generated` is an ISO 8601 UTC time. `plugins` holds one entry per id, sorted by id. Its own `version`, `minRig`,
  `description`, `zip` and `permissionsSummary` are one release: the newest, unless `newer` (below) holds later ones.
  `permissionsSummary` (optional) is a few short lines for the list; Rig still shows the full permission sheet (§13)
  before it enables anything.
- `zip.url` is an HTTPS download, a release asset of the plugin's own repository, named `<id>-<version>.zip`. Rig
  checks `size` and `sha256` before it opens the zip, then checks `SIGNATURE.json` as for any signed plugin.
- `soundPack` (optional, Rig 2.8; also on a release in `newer` or `large`) is `{name, version, size}`, so that Available can say
  what comes along. What Rig downloads is what the signed manifest names (§9.12). Earlier Rigs ignore it.
- `revoked` lists versions Rig must not install, and stops and disables when installed (`stop.reason` `revoked`). A
  revoked version is never in `plugins`, nor in an entry's `newer`.
- The tools: `rigp catalogue add --index <index.json> --key <pem> --zip <zip> --url <url>` adds a release from a signed
  zip, in the entry or its `newer` (§19.1), and refuses a downgrade, changed bytes under the same version, or a revoked
  version. `rigp catalogue revoke … --id <id> --version <v>` adds a revocation; `rigp catalogue sign` re-signs. Each
  bumps `seq` by one, sets `generated` and signs. `rigp catalogue verify <index.json>` checks one.

### 19.1 Releases for later Rigs: `newer` (from Rig 2.2)

When a plugin's next version needs a later Rig, people on the earlier Rig should still be able to install the last
version that runs there. So an entry may hold later releases beside its own:

```json
{ "id": "com.example.stage", "name": "Stage", "version": "1.0.1", "minRig": "2.1.0", "description": "…",
  "kind": "integration", "zip": { "url": "…/com.example.stage-1.0.1.zip", "sha256": "<hex>", "size": 41234 },
  "permissionsSummary": ["…"],
  "newer": [
    { "version": "1.1.0", "minRig": "2.2.0", "description": "…",
      "zip": { "url": "…/com.example.stage-1.1.0.zip", "sha256": "<hex>", "size": 43210 },
      "permissionsSummary": ["…"] } ] }
```

- The entry's own fields are the release for the earliest Rig. **Rig 2.1 reads only those**: it ignores fields it
  doesn't know, `newer` included (the signature covers it all the same).
- Each release in `newer` has `version`, `minRig` and `zip`, by the same rules as the entry's, and optionally
  `description` (without one, the entry's) and `permissionsSummary` (without one, none is shown). `id`, `name` and
  `kind` are the entry's.
- At most 8 releases. Each `version` is above the entry's, by semver precedence, and listed once. The tools also write
  them in order, with both `version` and `minRig` going up from the entry through the list, so each release is the
  newest one for some Rig; `rigp catalogue verify` checks that.
- **Rig 2.2 and later pick, per plugin**, the highest version that isn't revoked and whose `minRig` they meet, among
  the entry's own release and `newer`. What Available shows, updates, installs and the download checks all use that
  release. When none fits, Available says which Rig the plugin needs: the lowest `minRig` listed.
- A malformed `newer` makes the whole catalogue invalid, as any malformed entry does.
- **`large`** (from Rig 2.8) is a second list like `newer`, for releases whose zip is over 72 MiB, up to 160 MiB, with a
  `minRig` of 2.8.0 or later. They can't be in `newer`: Rig 2.2 reads that and refuses the whole catalogue for one zip over
  72 MiB. Earlier Rigs don't look at `large` and offer the entry or a `newer` release. So a plugin needs a release of at most
  72 MiB in the catalogue before it can have a large one. `rigp catalogue add` puts each release in the right list.
- `rigp catalogue add` puts a release where it belongs. It takes the place of every older version that needs the same
  Rig or a later one; an older version for earlier Rigs stays. So 1.1.0 for Rig 2.2.0 goes in `newer` beside 1.0.1 for
  Rig 2.1.0, and a later 1.0.2 for Rig 2.1.0 replaces 1.0.1. A version is refused as a downgrade when a newer one listed
  runs on every Rig it does. `rigp catalogue revoke` takes the version out; if it was the entry's own, the next release
  becomes the entry.

### 19.2 Updates (from Rig 2.6)

A plugin's page in Settings › Plugins has a switch, **Update automatically**.

| the plugin | new versions come from | the switch at first |
| --- | --- | --- |
| signed, installed from the catalogue | the catalogue | on |
| signed, added from a folder, in the catalogue, that folder unchanged since | the catalogue; the first update makes it a catalogue plugin | on |
| signed, not in the catalogue, or its folder was changed since | its folder, by hand (Update from folder) | none |
| unsigned, added from a folder | its folder | off |

- An update installs at a quiet moment: two minutes without playing, no drone, no recording, no plugin playing, and your
  plugin's window and import closed. Your plugin gets `stop` with reason `reload`, then starts again if it was running. Keep
  what you need in `storage`: it stays, and so do the settings and the user's own sounds.
- An update by itself never asks for more. If the new version's `permissions` or `kind` go beyond what the user approved, it
  waits until the user updates and sees the sheet (§13). From Rig 2.8 other `exports` don't count for a signed plugin from the
  catalogue: new ones can be taught at once, and the notice says how many there are. Keep an export's `name` when you change its
  `label`: a pedal or key the user taught it is kept by the name.
- It never changes the `id`, never goes to a lower or the same `version`, and never goes from signed to unsigned.
- **From a folder**, Rig looks at `manifest.json` at launch, when Settings › Plugins opens and every 15 minutes. It takes a
  higher `version` once every file is on the Mac and nothing has changed for 30 seconds (10 minutes if a file the installed
  version has is gone, or if only `manifest.json` is new). So change the other files first and raise `version` last. If a sync
  stopped halfway and Rig took a mixed copy, Update from folder replaces it.
- **Working on a signed plugin?** While the folder you added it from differs from what is installed, the catalogue leaves your
  copy alone. If the folder is unchanged and you want to stay on that version, turn the switch off.

### 19.3 Sound packs: `packs` (from Rig 2.9)

```json
"packs": [
  { "id": "com.example.grand", "name": "Concert Grand", "version": "1.0.0", "minRig": "2.9.0", "description": "…", "kind": "content",
    "zip": { "url": "…/com.example.grand-1.0.0.zip", "sha256": "<hex>", "size": 1234 },
    "soundPack": { "name": "Concert Grand", "version": "1.0.0", "size": 112503861 }, "group": "concert-grand", "label": "Full" } ]
```

- A second list beside `plugins`, under the same signature: the same entry with `kind` `content`, its `soundPack`, and optionally `newer`.
  An id is in one of the two lists. `revoked` is for both.
- **Rig 2.1 to 2.8 don't look at `packs`** and ignore it. In `plugins` each of them would offer a sound pack as a plugin that needs a later Rig.
- `group` (1–32 of `a-z 0-9 -`) and `label` (1–24 characters) go together: entries of one group are one row, in the list's order, the labels
  its choice. The first one's `name` and `description` are the row's.
- `rigp catalogue add` puts a sound pack here; `--group` and `--label` set the two, and a later version keeps them.
