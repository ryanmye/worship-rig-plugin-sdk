// The spec round: spec/api.md, spec/permissions.md and the schemas say what Rig 2.0's host does (PL2, PL3, PL4), and
// state the orchestrator's rulings. Each test pins one ruling or host rule in the text, so dropping it fails here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const text = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
/** Whitespace collapsed, so a rule may wrap anywhere. */
const flat = (s) => s.replace(/\s+/g, ' ');
const api = flat(text('spec/api.md'));
const perms = flat(text('spec/permissions.md'));
const messages = JSON.parse(text('spec/messages.schema.json'));

/** The section of `md` from `heading` to the next heading of the same or a higher level. */
function section(md, heading) {
  const i = md.indexOf(heading);
  assert.ok(i >= 0, `${heading} not found`);
  const level = /^#+/.exec(heading)[0].length;
  const rest = md.slice(i + heading.length);
  const next = rest.search(new RegExp(`\\n#{1,${level}} `));
  return flat(next < 0 ? rest : rest.slice(0, next));
}
const raw = text('spec/api.md');
const s93 = section(raw, '### 9.3 Importers');
const s111 = section(raw, '### 11.1 Error codes');
const s13 = section(raw, '## 13. Permissions');

test('ruling: a path where a handle goes answers scope (§11.1, §9.3)', () => {
  assert.match(s111, /\| `scope` \|[^|]*a path where a handle goes/);
  assert.match(s93, /A path where a handle goes[^.]{0,120}answers `scope`/);
});

test('ruling: a commit is atomic per item, and items committed before an abort stay', () => {
  assert.match(s93, /A commit is atomic per item/);
  assert.match(s93, /Items already committed stay installed/);
  assert.doesNotMatch(s93, /nothing is installed\.?$|staging is deleted and nothing is installed/);
  assert.match(perms, /Atomic per item\.[^.]*installed whole or not at all/);
  assert.match(perms, /items already committed stay installed/);
});

test('ruling: a refused item is quarantined with a reason, not deleted', () => {
  assert.match(s93, /A refused item is not deleted: Rig moves it to a quarantine folder/);
  assert.match(perms, /A refused item is quarantined, not deleted\..{0,200}reason\.json/);
  assert.doesNotMatch(perms, /the item's staging is deleted/);
});

test('ruling: rescanned reports the truth (false in Rig 2.0)', () => {
  assert.match(s93, /`rescanned` says whether.{0,80}In Rig 2\.0 it is always `false`/);
});

test('ruling: picks bind to read[i] by index, and welcome lists them in index order', () => {
  assert.match(s93, /bound to that entry's \*\*index\*\*/);
  assert.match(s93, /or moves entries around, voids the pick/);
  assert.match(api, /`grants\.read` is a list of \*\*handles\*\*.{0,200}in the order of the manifest's `read` entries/);
  assert.match(perms, /Each pick is bound to its entry's index\..{0,300}reorders entries, voids the pick/);
  assert.match(messages.$defs.grants.description, /order of the manifest's read entries/);
});

test('ruling: /~f/ streams have their own caps, outside §12.1', () => {
  assert.match(s93, /These streams have their own limits, apart from §12\.1/);
  assert.match(s93, /\*\*4 running and 4 waiting\*\* per plugin, and 8 running across all plugins/);
  assert.match(s93, /\*\*40 a second, burst 80\*\*; over it, HTTP 503/);
  assert.match(s93, /at most \*\*16 MiB\*\*/);
  assert.match(s93, /answers \*\*413\*\*; a multi-range or unsatisfiable `Range` answers \*\*416\*\*/);
  assert.match(api, /\| `fs` \(importers\) \|[^|]*4 running and 4 waiting, 8 across plugins, 40 new a second/);
});

test('ruling: approvals are bound to the set shown; quiet upgrades shrink them; Disable keeps, Remove drops', () => {
  for (const md of [s13, perms]) {
    assert.match(md, /approval (is for exactly|\*\*shrinks\*\*|shrinks)/);
    assert.match(md, /changes `kind` shows the full sheet/);
    assert.match(md, /\*\*Disable\*\* stops the plugin and keeps its approval/);
    assert.match(md, /\*\*Remove\*\*[^.]*drops/);
  }
  assert.match(perms, /An approval is for exactly the permissions the sheet showed/);
  assert.match(perms, /a sheet of \*\*only the new permissions\*\*/);
});

test('host: permissions.md words the sheet with PL4\'s table', () => {
  for (const line of [
    'Add instruments to My Samples (up to *N* GB)', 'Add pads to My Pads (up to *N* GB)',
    'Add song packs to My Samples (patch packs) (up to *N* GB)', '(up to *N* GB a run, in all)',
    'Write up to *N* GB a run', 'Convert audio to AAC or WAV for what it adds', 'Control Rig:',
    'on your local network (or: on the internet)', 'to MIDI Learn and pedals',
    'Show short messages in Rig (at most one every 10 seconds)', 'Nothing: it asks for no permissions.',
    'Not signed: nobody has reviewed this plugin.', '(none until you type one)',
  ]) assert.ok(perms.includes(line), line);
});

test('host: the samples manifest key allowlist is in permissions.md', () => {
  for (const k of ['id', 'name', 'category', 'group', 'ext', 'format', 'dir', 'notes', 'layers', 'release',
    'gainTrim', 'undampedFrom', 'maxSec', 'maxMonoLossDb', 'widthDefault', 'license', 'attribution']) {
    assert.match(perms, new RegExp(`an instrument's keys are [^;]*\`${k}\``), k);
  }
  assert.match(perms, /each with only `vel`, `velocity`, `dir`, `files`, `notes` and `ext`/);
});

test('host: collisions, staging depth, per-call out, and the run budget are written down', () => {
  assert.match(s93, /answers `failed` with a message that starts `exists`/);
  assert.match(s111, /\| `failed` \|[^|]*starts `exists`/);
  assert.match(s93, /at most \*\*16\*\* segments/);
  assert.match(s93, /an `out` from another call answers `scope`/);
  assert.match(s93, /The file count includes each folder `out\.mkdir` makes and each conversion/);
});

test('host: dot files are skipped by a folder install, and the spec no longer says refused', () => {
  assert.match(api, /\*\*Dot files are skipped; `__MACOSX` is refused\.\*\*/);
  assert.doesNotMatch(api, /Dot files are refused/);
});

test('host: progressItem in the schema is closed, with the five fields the SDK sends (sdk.test.mjs)', () => {
  const item = messages.$defs.progressItem;
  assert.equal(item.additionalProperties, false);
  assert.deepEqual(Object.keys(item.properties).sort(), ['done', 'key', 'name', 'state', 'total']);
});

test('PL3 follow-up: await commits before answering; a late commit installs and is reported on its own', () => {
  assert.match(s93, /\*\*Await your `out\.commit` calls before you answer\.\*\*/);
  assert.match(s93, /A commit still in flight then still installs, but it lands late/);
});

test('PL3 follow-up: an importer that ignores cancel is stopped with reason user; 8-channel AAC fails', () => {
  assert.match(s93, /is answered `cancelled` by Rig, and the plugin is stopped with reason `user`/);
  assert.match(api, /`user` also covers an importer that ignored `importer\.cancel`/);
  assert.match(s93, /An 8-channel source converted to `aac` answers `failed`/);
});

test('PL3 follow-up: a skipped pick leaves no placeholder, and later handles move up', () => {
  assert.match(api, /has \*\*no handle and no placeholder\*\*: the list is shorter than `read`/);
  assert.match(api, /every later handle moves up one place/);
  assert.match(api, /couldn't be opened within 2 s/);
});
