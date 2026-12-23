# Worship Rig plugin SDK

The plugin API for [Worship Rig](https://github.com/ryanmye/worship-rig): the spec, its JSON schemas, a JavaScript
SDK and `rigp`, a command-line tool. API **1.7**. MIT licensed.

Plugins run as sandboxed JavaScript inside Rig, one hidden WebKit view each, and talk to Rig in JSON over a message
channel. Each asks for its permissions up front, and Rig shows them before it enables anything.

- **Rig 2.0** runs plugins behind a hidden developer switch (`spec/api.md` §15): importers and content packs, installed
  from a folder.
- **Rig 2.1** shows Settings › Plugins to everyone. Its **Available** list installs signed plugins from the catalogue
  (§16, §19), and integrations (plugins that follow or control Rig for another app) run from 2.1.
- **Rig 2.1.1** lets anyone add a plugin from a folder (Settings › Plugins › **Add a plugin from a folder**). Rig
  says these aren't checked by it and asks people to add only plugins they trust.
- **Rig 2.2** (API 1.1) adds the `play` permission: an integration decides which notes, when, and Rig plays them on
  the user's own instruments within its caps (`spec/api.md` §9.5). A plugin written for API 1.0 runs unchanged.
- **Rig 2.2** (API 1.1) adds the `panel` permission: an importer or integration gets its own tab in Perform's sidebar,
  which Rig draws from the plugin's list of controls (`spec/api.md` §9.6). A plugin written for API 1.0 runs unchanged.
- **Rig 2.3** (API 1.2) adds the `window` permission: an integration may have a window of its own, with a page it draws
  itself (`spec/api.md` §9.8); and the `sounds` permission: it may play recordings, its own and ones the user adds (§9.9). Plugins written for API 1.0 or 1.1 run unchanged.
- **Rig 2.4** (API 1.3) adds `fade` to a played note (it rises from silence over up to 8 s) and `play.level` (a plugin
  swells and thins its own notes) (`spec/api.md` §9.5). Older plugins run unchanged.
- **Rig 2.9** (API 1.7): the `keys` permission, the notes the player plays while your plugin listens (`spec/api.md` §9.13); `away` and `room`
  for your own notes (§9.5); and a sound pack by itself, which Settings offers under **More sounds** (§9.14).
- **Rig 2.8** (API 1.6): a plugin can bring its own sampled sounds into My Samples (`soundPack`, `spec/api.md` §9.12), up to 320 `sounds`, 48 options in a choice, and `halfMemory` / `reach` for songs that need less
  memory.
- **Rig 2.6** (API 1.5): `mini: true` on up to four panel items puts them on the card the menu-bar popover shows while the
  plugin plays (`spec/api.md` §9.6). Without it Rig picks them.
- **Rig 2.5** (API 1.4) adds the `songs` permission: a plugin describes a song in plain JSON, and Rig makes it in the user's
  library with the instruments that are there (`spec/api.md` §9.10). Older plugins run unchanged.
- **Rig 2.5** (API 1.4) lets a plugin say where its notes and sounds sit round the listener, for the user's Surround
  setting (`spec/api.md` §9.11). Older plugins run unchanged.

```text
spec/api.md                  the API, for plugin authors: start here
spec/permissions.md          what each permission allows, and how Rig words it
spec/*.schema.json           manifest and message schemas (JSON Schema 2020-12)
sdk/js/rig-plugin.js         the SDK: one ES module, no dependencies; copy it into your plugin
sdk/js/rig-window.js         for the page of a plugin's own window (API 1.2)
tools/rigp.mjs               validate | sign | verify | pack | sounds | catalogue | keygen (Node 22, no dependencies)
tools/release-plugin.sh      sign, pack, publish and list one plugin (for the catalogue's owner)
examples/hello-importer/     a minimal importer plugin
examples/hello-play/         a minimal `play` plugin (API 1.1): a pedal plays a broken chord in the song's key
examples/hello-panel/        a minimal `panel` plugin (API 1.1): a sidebar tab with a mood, a switch and a level
examples/hello-window/       a minimal `window` plugin (API 1.2): a light show in a window of its own
examples/hello-sounds/       a minimal `sounds` plugin (API 1.2): a loop, a one-shot, and the user's own (run make-sounds.mjs first)
examples/hello-songs/        a minimal `songs` plugin (API 1.4): one mood from a text, and what is missing for it
examples/hello-surround/     places its notes round the listener (API 1.4), with Rig's own Surround switch
examples/manifests/          two sample manifests: an importer and a set-list follower
test/vectors/                signing and catalogue test vectors, for other implementations
```

## Write a plugin

1. Make a folder with a `manifest.json` (§4) and your entry file, and copy `sdk/js/rig-plugin.js` beside it.
   `examples/hello-importer/` is a complete small one.
2. Check it as you go:

   ```sh
   node tools/rigp.mjs validate path/to/your-plugin
   ```

3. In Rig 2.1.1 or later, Settings › Plugins › **Add a plugin from a folder** › **Choose folder…**, then
   **Update from folder** picks up your changes. Turn on the developer switch (§15) for the Web Inspector on plugin
   views. (Rig 2.0 – 2.1.0: turn on the developer switch first; the buttons are **Install from folder…** and
   **Reload**.)
4. Pack it to share it:

   ```sh
   node tools/rigp.mjs pack path/to/your-plugin          # writes <id>-<version>.zip and prints its sha256 and size
   ```

Use your own reverse-DNS `id` (`com.example.pads`). Your plugin may say it is "for Worship Rig", but may not use the
name otherwise or claim to be official (§17). You may license your own plugin however you like.

## rigp

Node 22 or later, nothing to install. Exit codes: 0 ok, 1 problems found, 2 bad usage.

```sh
node tools/rigp.mjs validate <dir | manifest.json>   # schema, the rules a schema can't hold, file names
node tools/rigp.mjs pack <dir> [-o out.zip]          # a deterministic zip, files at its root; prints sha256 and size
node tools/rigp.mjs verify <dir | plugin.zip>        # SIGNATURE.json: every hash, no unlisted file, the signature
node tools/rigp.mjs catalogue verify <index.json>    # a catalogue's shape and signature
node tools/rigp.mjs sounds pack <folder> --version <v> [--url <zip's address>] [--earlier <digest | folder | zip>]... [-o out.zip]
                                                     # sampled sounds for a plugin: the zip, and its "soundPack" block
node tools/rigp.mjs sounds check <dir> <folder | zip> # are these the sounds the plugin names?
```

`verify` checks signatures against the two public keys Rig pins (§16). `--trust <id>=<base64 key>` adds a key for
one run, for tests; Rig itself trusts only its pinned keys.

## Signing and the catalogue

Only plugins signed with a key Rig pins install from the Available list. The project owner signs on his own machine;
the private keys are never in a repository or CI. If you would like your plugin listed, open an issue on Worship Rig
with a link to its public source.

The commands, for the record (§16 and §19 have the formats):

```sh
node tools/rigp.mjs sign <dir> --key <private.pem> [--key-id rig-2026-a]   # writes SIGNATURE.json
node tools/rigp.mjs catalogue add    --index <index.json> --key <pem> --zip <id-ver.zip> --url <https://…/id-ver.zip>
                                     [--summary <line>]... [--no-summary]
node tools/rigp.mjs catalogue revoke --index <index.json> --key <pem> --id <plugin id> --version <v> [--version <v>]...
node tools/rigp.mjs catalogue sign   --index <index.json> --key <pem>
node tools/rigp.mjs keygen <out-dir> <key-id>        # private.pem (mode 600) and public.txt, for a key rotation
```

`sign` refuses a key whose public half isn't the pinned key it names, dot files, symlinks, odd file names, an invalid
manifest, and any file holding a private key. Each `catalogue` change verifies the current file first, bumps `seq`
by one, sets `generated` and re-signs; `add` takes the entry from the signed zip itself and refuses a downgrade, new
bytes under an old version, or a revoked version. With no `--summary`, `add` writes a short permissions summary from
the manifest.

A version that needs a later Rig than the one listed doesn't replace it: `add` puts it in the entry's `newer` (§19.1),
and each Rig installs the newest version it can run. The output names the release each Rig gets.

From Rig 2.6 a new release in the catalogue also reaches people who added the signed plugin from a folder, and an unsigned
plugin can update from its own folder if the user turns that on. `spec/api.md` §19.2 has the rules.

### Releasing a plugin

`tools/release-plugin.sh` does a whole release of one plugin from its own repository:

```sh
tools/release-plugin.sh --dry-run <plugin-dir> <private.pem> <worship-rig checkout>   # everything local, prints the plan
tools/release-plugin.sh           <plugin-dir> <private.pem> <worship-rig checkout>   # the same, then asks y/N
```

It takes the plugin folder as committed at HEAD (`git archive`, so uncommitted files are never released), signs,
verifies, packs and verifies the zip, and updates a copy of the catalogue. A real run then shows the plan and asks
before it creates the GitHub release `v<version>` in the plugin's repository (`--repo owner/name`, default: the
origin remote) with the zip attached, checks the uploaded asset's sha256, and writes the signed catalogue to
`docs/site/plugins/index.json` in the checkout. Committing and pushing the catalogue is left to you; it prints the
commands. It needs `gh`, signed in, for a real run.

## Tests

```sh
npm test                      # node --test; no install step, there are no dependencies
node test/lib/vectors.mjs --write   # rebuild test/vectors/ after a deliberate format change
```

`test/vectors/` holds a signed plugin, its zip, two signed catalogues (`index-newer.json` has releases for later Rigs,
with the one each Rig picks in `vectors.json`), canonical JSON cases and cases that must fail,
all made with a throwaway test key whose public half is in `vectors.json` (its seed is public in
`test/lib/vectors.mjs`, so never trust it outside tests).

## Licence

MIT (`LICENSE`): the spec, the schemas, the SDK and the tools.
