// Review round 1 (docs/reviews/pl1-skeptic.md): one test per finding that a schema or the validator decides.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '../tools/schema-lite.mjs';
import { currentSnapshot, SNAPSHOT_FILE } from './lib/snapshot.mjs';
import { MANIFESTS, MESSAGES, HOST_METHODS, PLUGIN_TYPES, HOST_TYPES } from './lib/fixtures.mjs';

const read = (p) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const manifestSchema = read('spec/manifest.schema.json');
const messagesSchema = read('spec/messages.schema.json');
const manifest = compile(manifestSchema);
const any = compile(messagesSchema);
const fromPlugin = compile(messagesSchema, { entry: '#/$defs/fromPlugin' });
const fromHost = compile(messagesSchema, { entry: '#/$defs/fromHost' });
const PROTO = ['constructor', 'toString', '__proto__', 'valueOf', 'hasOwnProperty', 'isPrototypeOf',
  'propertyIsEnumerable', 'toLocaleString', '__defineGetter__', '__lookupGetter__'];
/** JSON.parse makes "__proto__" an own key, as a host reading JSON text would see it. */
const withKey = (obj, key, value) => {
  const rest = JSON.stringify(obj).slice(1);
  return JSON.parse(`{${JSON.stringify(key)}:${JSON.stringify(value)}${rest === '}' ? '' : ','}${rest}`);
};

// ---- S1 ----

test('S1: validator: inherited names are not declared properties, nor present for required', () => {
  const v = compile({ type: 'object', properties: { a: true }, additionalProperties: false });
  for (const k of PROTO) assert.equal(v(withKey({ a: 1 }, k, 'x')).valid, false, k);
  const r = compile({ required: ['toString', 'constructor'] });
  assert.equal(r({}).valid, false);
  assert.equal(r(withKey(withKey({}, 'toString', 1), 'constructor', 1)).valid, true);
  const d = compile({ dependentRequired: { a: ['valueOf'] } });
  assert.equal(d({ a: 1 }).valid, false);
  assert.throws(() => compile({ $ref: '#/constructor' }), /unresolved/);
});

test('S1: manifest: prototype-named keys are unknown fields everywhere', () => {
  const m = MANIFESTS.importer;
  for (const k of PROTO) {
    assert.equal(manifest(withKey(m, k, 'https://evil.example/x.js')).valid, false, `root ${k}`);
    assert.equal(manifest({ ...m, permissions: withKey(m.permissions, k, { net: 1 }) }).valid, false, `perm ${k}`);
    const secret = withKey({ key: 'a', type: 'secret', label: 'S' }, k, 'hunter2');
    assert.equal(manifest({ ...m, settings: [secret] }).valid, false, `setting ${k}`);
  }
});

// ---- S3 ----

test('S3: each direction has its own entry point; wrong-direction types and methods are refused', () => {
  for (const msg of MESSAGES) {
    const plugin = fromPlugin(msg).valid;
    const host = fromHost(msg).valid;
    const isCall = msg.t === 'call';
    const hostCall = isCall && HOST_METHODS.includes(msg.method);
    assert.equal(plugin, PLUGIN_TYPES.includes(msg.t) && !hostCall, `fromPlugin ${msg.t} ${msg.method || ''}`);
    assert.equal(host, HOST_TYPES.includes(msg.t) && !(isCall && !hostCall), `fromHost ${msg.t} ${msg.method || ''}`);
  }
  // the reviewer's vectors
  const spoof = [
    { v: 1, t: 'welcome', api: '1.0', rig: '2.0.0', grants: {}, settings: {}, limits: {} },
    { v: 1, t: 'stop', reason: 'x' },
    { v: 1, t: 'event', name: 'system.wake' },
    { v: 1, t: 'ping', n: 1 },
    { v: 1, t: 'call', id: 1, method: 'importer.scan', args: { roots: ['h1'] } },
    { v: 1, t: 'call', id: 1, method: 'settings.migrate', args: { from: 1, to: 2, values: {} } },
    { v: 1, t: 'call', id: 1, method: 'action.invoke', args: { name: 'next' } },
  ];
  for (const m of spoof) {
    assert.equal(any(m).valid, true, 'well formed');
    assert.equal(fromPlugin(m).valid, false, `a plugin may not send ${m.t} ${m.method || ''}`);
  }
  assert.equal(fromHost({ v: 1, t: 'hello', api: '1.0', id: 'a.b', version: '1.0.0' }).valid, false);
  assert.equal(fromHost({ v: 1, t: 'call', id: 1, method: 'fs.list', args: { h: 'h1' } }).valid, false);
});

test('S3: call ids are 0..2^53-1 or 1-64 printable ASCII characters', () => {
  const c = (id) => any({ v: 1, t: 'call', id, method: 'rig.info' }).valid;
  assert.equal(c(0), true);
  assert.equal(c(9007199254740991), true);
  assert.equal(c(9007199254740992), false);
  assert.equal(c(1e300), false);
  assert.equal(c(-1), false);
  assert.equal(c(1.5), false);
  assert.equal(c('a'), true);
  assert.equal(c('~'.repeat(64)), true);
  for (const bad of ['', 'x'.repeat(65), 'a b', 'a\n', 'é', '\u0000']) {
    assert.equal(c(bad), false, JSON.stringify(bad));
  }
  assert.equal(any({ v: 1, t: 'result', id: 'x'.repeat(65), ok: true }).valid, false);
});

// ---- N1: the rule snapshot and shared vectors ----

test('N1: every rule and its value match the committed snapshot (a deleted or loosened rule fails)', () => {
  const committed = JSON.parse(readFileSync(SNAPSHOT_FILE, 'utf8'));
  const now = currentSnapshot();
  for (const which of ['manifest', 'messages']) {
    const gone = Object.keys(committed[which]).filter((r) => !(r in now[which]));
    const added = Object.keys(now[which]).filter((r) => !(r in committed[which]));
    const changed = Object.keys(now[which]).filter((r) => r in committed[which] &&
      JSON.stringify(now[which][r]) !== JSON.stringify(committed[which][r]));
    assert.deepEqual({ gone, added, changed }, { gone: [], added: [], changed: [] },
      `${which}: rules differ from test/rules.snapshot.json; if on purpose, run node test/lib/snapshot.mjs --write`);
  }
});

// Strings no path, handle, staging id, cursor or id may be (review N1, N3, N12).
const TRAVERSAL = ['..', 'a/../b', '../x', '/x', '.x', 'a/.x', 'x\n', 'x\r', 'x\u2028', 'x\\y', '~f/h1', '~', 'C:x',
  '%2e%2e/x', 'a//b', 'a/', '', ' x', 'x ', 'x.', 'a\u0000b', 'é', 'a'.repeat(300), 'a'.repeat(10000)];

function argsFor(kind, value) {
  switch (kind) {
    case 'relPath': return { v: 1, t: 'call', id: 1, method: 'out.mkdir', args: { out: 'o1', path: value } };
    case 'stagedPath': return { v: 1, t: 'call', id: 1, method: 'convert', args: { src: 'h1', dst: `o1:${value}`,
      format: 'wav' } };
    case 'handleId': return { v: 1, t: 'call', id: 1, method: 'fs.open', args: { h: value } };
    case 'outId': return { v: 1, t: 'call', id: 1, method: 'out.abort', args: { out: value } };
    case 'cursor': return { v: 1, t: 'call', id: 1, method: 'fs.list', args: { h: 'h1', cursor: value } };
    case 'callId': return { v: 1, t: 'call', id: value, method: 'rig.info' };
    case 'scanKey': return { v: 1, t: 'call', id: 1, method: 'importer.import', args: { keys: [value], out: 'o1' } };
    default: throw new Error(kind);
  }
}

test('N1/N3/N12: shared traversal and odd-string vectors against every path, handle, id and cursor rule', () => {
  const passes = {
    // values a rule may accept even though they look odd; anything else in TRAVERSAL must be refused
    // with ".wav" appended (convert's rule), "x " and "x." become the ordinary names "x .wav" and "x..wav"
    relPath: [],
    stagedPath: ['x ', 'x.'],
    handleId: [],
    outId: [],
    // a cursor is an opaque token too, but at most 256 characters
    cursor: ['..', 'a/../b', '../x', '/x', '.x', 'a/.x', '~f/h1', '~', 'C:x', '%2e%2e/x', 'a//b', 'a/', 'x.', 'x\\y'],
    // opaque tokens: any printable ASCII, so these are fine there (they are never used as paths)
    callId: ['..', 'a/../b', '../x', '/x', '.x', 'a/.x', '~f/h1', '~', 'C:x', '%2e%2e/x', 'a//b', 'a/', 'x.', 'x\\y'],
    scanKey: ['..', 'a/../b', '../x', '/x', '.x', 'a/.x', '~f/h1', '~', 'C:x', '%2e%2e/x', 'a//b', 'a/', 'x.', 'x\\y'],
  };
  for (const [kind, ok] of Object.entries(passes)) {
    for (const s of TRAVERSAL) {
      const v = argsFor(kind, kind === 'stagedPath' ? `${s}.wav` : s);
      const expect = ok.includes(s);
      const shown = s.length > 20 ? `${s.slice(0, 8)}…(${s.length})` : s;
      assert.equal(any(v).valid, expect, `${kind} ${JSON.stringify(shown)}`);
    }
  }
  // the same path rule in the manifest: entry and content folders
  for (const s of TRAVERSAL) {
    // as with convert's ".wav", the ".js" suffix turns "x " and "x." into the ordinary names "x .js" and "x..js"
    const entryOk = ['x ', 'x.'].includes(s);
    assert.equal(manifest({ ...MANIFESTS.importer, entry: `${s}.js` }).valid, entryOk, `entry ${JSON.stringify(s)}`);
    const c = { ...MANIFESTS.content, content: { samples: [s] } };
    assert.equal(manifest(c).valid, false, `content ${JSON.stringify(s.slice(0, 20))}`);
  }
  // limits: segments up to 255 characters, paths up to 1024
  const seg = 'a'.repeat(255);
  assert.equal(any(argsFor('relPath', seg)).valid, true);
  assert.equal(any(argsFor('relPath', `${seg}b`)).valid, false);
  assert.equal(any(argsFor('relPath', Array(4).fill(seg).join('/'))).valid, true); // 1023
  assert.equal(any(argsFor('relPath', `${Array(4).fill(seg).join('/')}/ab`)).valid, false); // 1026
});

test('N3: no identifier accepts a trailing line terminator', () => {
  for (const nl of ['\n', '\r\n', '\u2028', '\u0085']) {
    assert.equal(manifest({ ...MANIFESTS.importer, id: `com.example.x${nl}` }).valid, false);
    assert.equal(manifest({ ...MANIFESTS.importer, entry: `main.js${nl}` }).valid, false);
    assert.equal(manifest({ ...MANIFESTS.importer, version: `1.0.0${nl}` }).valid, false);
    assert.equal(any({ v: 1, t: 'hello', api: `1.0${nl}`, id: 'a.b', version: '1.0.0' }).valid, false);
  }
});

// ---- N8 ----

test('N8: display text is capped and has no control, separator or bidi characters', () => {
  const m = MANIFESTS.importer;
  assert.equal(manifest({ ...m, name: 'x'.repeat(64) }).valid, true);
  assert.equal(manifest({ ...m, name: 'x'.repeat(65) }).valid, false);
  assert.equal(manifest({ ...m, author: 'x'.repeat(101) }).valid, false);
  assert.equal(manifest({ ...m, description: 'x'.repeat(1001) }).valid, false);
  assert.equal(manifest({ ...m, name: '\u202eOfficial\n'.repeat(1000) }).valid, false);
  for (const ch of ['\n', '\t', '\u0000', '\u007f', '\u0085', '\u200e', '\u202e', '\u2066', '\u2028', '\u061c']) {
    assert.equal(manifest({ ...m, name: `a${ch}b` }).valid, false, `name ${JSON.stringify(ch)}`);
    const label = { ...m, permissions: { ...m.permissions, read: [{ ...m.permissions.read[0], label: `a${ch}` }] } };
    assert.equal(manifest(label).valid, false, `label ${JSON.stringify(ch)}`);
    assert.equal(any({ v: 1, t: 'status', state: 'ok', text: `a${ch}` }).valid, false, `status ${JSON.stringify(ch)}`);
  }
  assert.equal(manifest({ ...m, name: 'Café 🎹 Pads (ﬁ)' }).valid, true);
});

// ---- S4, S5 ----

test('S4: lists are paged and capped so every message fits 64 KiB', () => {
  const scan = compile(messagesSchema, { entry: '#/$defs/value.importer.scan' });
  const item = { key: 'k'.repeat(64), name: '鍵'.repeat(128), out: 'samples', bytes: 1e12 };
  const full = { items: Array(100).fill(item), next: '~'.repeat(256) };
  assert.equal(scan(full).valid, true);
  const bytes = Buffer.byteLength(JSON.stringify({ v: 1, t: 'result', id: '~'.repeat(64), ok: true, value: full }));
  assert.ok(bytes < 65536, `a full page is ${bytes} bytes`);
  assert.equal(scan({ items: Array(101).fill(item) }).valid, false);
  // importer.import keys and progress items
  const keys = Array(500).fill('k'.repeat(64));
  const imp = { v: 1, t: 'call', id: '~'.repeat(64), method: 'importer.import', args: { keys, out: 'o'.repeat(64) } };
  assert.equal(any(imp).valid, true);
  assert.ok(Buffer.byteLength(JSON.stringify(imp)) < 65536);
  assert.equal(any({ ...imp, args: { ...imp.args, keys: [...keys, 'k'] } }).valid, false);
  const pItem = { key: 'k'.repeat(64), name: '鍵'.repeat(128), state: 'converting', done: 1e9, total: 1e9 };
  const prog = { v: 1, t: 'progress', state: 'importing', items: Array(100).fill(pItem), done: 1e9, failed: 1e9,
    total: 1e9 };
  assert.equal(any(prog).valid, true);
  assert.ok(Buffer.byteLength(JSON.stringify(prog)) < 65536);
  // settings defaults are capped in the manifest
  const text = { key: 't', type: 'text', label: 'T', default: 'x'.repeat(1025) };
  assert.equal(manifest({ ...MANIFESTS.importer, settings: [text] }).valid, false);
  const map = { key: 'm', type: 'map', label: 'M', default: Object.fromEntries(Array.from({ length: 65 }, (_, i) =>
    [`k${i}`, 1])) };
  assert.equal(manifest({ ...MANIFESTS.importer, settings: [map] }).valid, false);
  assert.equal(any({ v: 1, t: 'call', id: 1, method: 'fs.list', args: { h: 'h1', limit: 1001 } }).valid, false);
});

test('S5: convert writes .m4a for aac and .wav for wav, never another extension', () => {
  const c = (format, dst) => any({ v: 1, t: 'call', id: 1, method: 'convert', args: { src: 'h1', dst, format } }).valid;
  assert.equal(c('aac', 'o1:samples/C3.m4a'), true);
  assert.equal(c('wav', 'o1:samples/C3.wav'), true);
  for (const dst of ['o1:a.command', 'o1:a.terminal', 'o1:a.html', 'o1:a.wav', 'o1:a.m4a.command', 'o1:a']) {
    assert.equal(c('aac', dst), dst === 'o1:a.m4a', dst);
  }
  assert.equal(c('wav', 'o1:a.m4a'), false);
});

test('N9: the grantable action list in permissions.md is the schema\'s', () => {
  const doc = readFileSync(new URL('../spec/permissions.md', import.meta.url), 'utf8');
  const block = /<!-- grantable-actions -->\n([\s\S]*?)<!-- \/grantable-actions -->/.exec(doc);
  assert.ok(block, 'permissions.md marks the grantable list');
  const names = [...block[1].matchAll(/`([^`]+)`/g)].map((x) => x[1]);
  assert.deepEqual([...names].sort(), [...manifestSchema.$defs.actionName.enum].sort());
  assert.deepEqual(messagesSchema.$defs.actionName, manifestSchema.$defs.actionName);
});

// ---- review round 2 ----

test('R2-N2: display text also refuses invisible characters, tags, lone surrogates and long combining runs', () => {
  const m = MANIFESTS.importer;
  const bad = ['\ufeff', '\u200b', '\u2060', '\u2064', '\ufff9',
    '\ufffb', '\u{e0001}', '\u{e007f}', '\ud800', '\udfff'];
  for (const ch of bad) {
    assert.equal(manifest({ ...m, name: `a${ch}b` }).valid, false, `name ${JSON.stringify(ch)}`);
    assert.equal(any({ v: 1, t: 'status', state: 'ok', text: `a${ch}` }).valid, false, `status ${JSON.stringify(ch)}`);
  }
  assert.equal(manifest({ ...m, name: `e${'́'.repeat(5)}` }).valid, false, '5 combining marks in a row');
  assert.equal(manifest({ ...m, name: `e${'́'.repeat(4)}` }).valid, true, '4 are fine');
  for (const ok of ['a\u200db', 'a\u200cb', '👩\u200d💻 Keys', 'Café', '\u{1F3B9}']) {
    assert.equal(manifest({ ...m, name: ok }).valid, true, JSON.stringify(ok));
  }
});

test('R2-S1: a scan page that has a next cursor must have items', () => {
  const page = compile(messagesSchema, { entry: '#/$defs/value.importer.scan' });
  assert.equal(page({ items: [], next: 'k:1' }).valid, false);
  assert.equal(page({ items: [] }).valid, true, 'the last page may be empty');
  assert.equal(page({ items: [{ key: 'k', name: 'n', out: 'samples', bytes: 1 }], next: 'k:1' }).valid, true);
});

test('R2: the spec states the round 2 host rules', () => {
  const api = readFileSync(new URL('../spec/api.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
  const sdk = readFileSync(new URL('../sdk/js/rig-plugin.js', import.meta.url), 'utf8');
  const limit = (k) => Number(new RegExp(`${k}: (\\d+)`).exec(sdk)[1]);
  // R2-S1: whole-scan caps, in §9.3 and the budget table, equal to the SDK's
  const bold = (t) => `\\*\\*${t}\\*\\*`;
  const caps = `at most ${bold(`${limit('scanItems')} items`)} in at most ${bold(`${limit('scanPages')} pages`)}`;
  assert.match(api, new RegExp(caps));
  assert.match(api, /\| `importer\.scan`, a whole scan \|/);
  assert.match(api, /key that repeats across pages[^.]*`invalid`/);
  // R2-S2: the queue bound and what a timeout covers
  assert.match(api, /queue[^.]*1000 messages[^.]*32 MiB/);
  assert.match(api, /timeout counts from the call,\s+queueing\s+included/);
  // R2-N1: cursors are host-table tokens; foreign ones answer scope
  assert.match(api, /never encodes a path/);
  assert.match(api, /unknown, expired or[^.]*cursor[^.]*answers `scope`/);
  // R2-N6: samples manifest paths stay inside the item
  assert.match(api, /every path the `manifest` names.{0,120}inside the item/i);
});

// Every text file in the repo: what git tracks (plus new, unignored files), or, without git (a copy, a tarball),
// every file under the root that isn't in a dot folder or node_modules (review R3-N2).
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TEXT = /(\.(md|mjs|js|cjs|json|txt|ya?ml|html|css|sh|swift)|^(LICENSE|README|NOTICE|\.gitignore)[^/]*)$/;
function textFiles() {
  let all;
  try {
    all = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean);
  } catch {
    all = [];
    const walk = (rel) => {
      for (const e of readdirSync(join(ROOT, rel), { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) {
          if (!e.name.startsWith('.') && e.name !== 'node_modules') walk(r);
        } else if (e.isFile()) all.push(r);
      }
    };
    walk('');
  }
  return all.filter((f) => TEXT.test(f.split('/').pop()) || TEXT.test(f));
}

test('R2-N2, R3-N2: no text file holds a literal control, bidi or invisible character (they go in as escapes)', () => {
  const hidden = (n) => (n < 32 && n !== 9 && n !== 10 && n !== 13) || (n >= 0x7f && n <= 0x9f) || n === 0x61c ||
    (n >= 0x200b && n <= 0x200f) || (n >= 0x2028 && n <= 0x202e) || (n >= 0x2060 && n <= 0x2069) || n === 0xfeff ||
    (n >= 0xfff9 && n <= 0xfffb) || (n >= 0xe0000 && n <= 0xe007f);
  const files = textFiles();
  // docs/reviews/ is in the development repo only, not the public SDK
  const must = ['LICENSE', 'test/lib/fake-host.mjs', 'spec/api.md', 'test/vectors/vectors.json'];
  if (existsSync(join(ROOT, 'docs/reviews/pl1-skeptic.md'))) must.push('docs/reviews/pl1-skeptic.md');
  for (const f of must) {
    assert.ok(files.includes(f), `the scan covers ${f}`);
  }
  for (const f of files) {
    const found = [...readFileSync(join(ROOT, f), 'utf8')].map((c) => c.codePointAt(0)).filter(hidden);
    assert.deepEqual(found.map((n) => n.toString(16)), [], f);
  }
});

test('host: a progress item is closed, and counts stop at 2^40', () => {
  const p = (extra) => fromPlugin({ v: 1, t: 'progress', state: 'importing', ...extra });
  assert.equal(p({ items: [{ key: 'k', state: 'done' }] }).valid, true);
  assert.equal(p({ items: [{ key: 'k', state: 'done', note: 60 }] }).valid, false, 'an unknown item field');
  assert.equal(p({ done: 2 ** 40, total: 2 ** 40, failed: 0 }).valid, true);
  for (const k of ['done', 'failed', 'total']) assert.equal(p({ [k]: 2 ** 40 + 1 }).valid, false, k);
  assert.equal(p({ items: [{ key: 'k', state: 'done', done: 2 ** 40 + 1 }] }).valid, false);
  // other message objects stay open (readers ignore fields they don't know)
  assert.equal(fromPlugin({ v: 1, t: 'status', state: 'ok', extra: 1 }).valid, true);
});
