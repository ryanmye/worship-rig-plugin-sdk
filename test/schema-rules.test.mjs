// Every rule in spec/manifest.schema.json and spec/messages.schema.json gets one valid and one invalid case.
// The valid cases are the fixtures (and the proposal's examples); the invalid cases are generated per rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile, listRules, errorPaths } from '../tools/schema-lite.mjs';
import { ruleCases } from './lib/rule-cases.mjs';
import { MANIFESTS, MESSAGES, VALUES, directionsOf } from './lib/fixtures.mjs';

const read = (p) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const manifestSchema = read('spec/manifest.schema.json');
const messagesSchema = read('spec/messages.schema.json');

/** docs: documents for the root, or [entry, document] pairs. */
function checkAllRules(name, schema, docs) {
  const validators = new Map();
  const covered = new Set();
  for (const item of docs) {
    const [entry, doc] = Array.isArray(item) && typeof item[0] === 'string' ? item : ['#', item];
    if (!validators.has(entry)) validators.set(entry, compile(schema, { entry }));
    const validate = validators.get(entry);
    const base = validate(doc);
    assert.equal(base.valid, true, `${name}: fixture should be valid: ${JSON.stringify(doc)}\n` +
      JSON.stringify(base.errors, null, 1));
    for (const c of ruleCases(schema, validate, doc, entry)) {
      const r = validate(c.doc);
      assert.equal(r.valid, false, `${name}: breaking ${c.rule} should fail: ${JSON.stringify(c.doc)}`);
      assert.ok(errorPaths(r.errors).includes(c.rule),
        `${name}: breaking ${c.rule} should report it; got ${errorPaths(r.errors).join(', ')}`);
      covered.add(c.rule);
    }
  }
  const missing = listRules(schema).filter((r) => !covered.has(r));
  assert.deepEqual(missing, [], `${name}: rules with no invalid case`);
  return covered.size;
}

test('manifest schema: every rule has a valid and an invalid case', () => {
  const docs = [...Object.values(MANIFESTS), read('examples/manifests/library-import.json'),
    read('examples/manifests/setflow.json'), read('examples/hello-importer/manifest.json')];
  const n = checkAllRules('manifest', manifestSchema, docs);
  assert.ok(n > 100);
});

test('messages schema: every rule has a valid and an invalid case', () => {
  const docs = [...MESSAGES, ...MESSAGES.flatMap((m) => directionsOf(m).map((e) => [e, m])), ...VALUES];
  const n = checkAllRules('messages', messagesSchema, docs);
  assert.ok(n > 150);
});

// A few rules spelled out by hand, so a reader can see what the generated cases mean.
const manifest = compile(manifestSchema);
const messages = compile(messagesSchema);
const withM = (over) => ({ ...MANIFESTS.importer, ...over });

const NAMED = [
  ['id is reverse-DNS', { id: 'com.example.ok' }, { id: 'noDotsHere' }],
  ['id is 3 to 64 characters', { id: 'a.b' }, { id: `com.${'a'.repeat(61)}` }],
  ['version is semver', { version: '1.0.0' }, { version: '1.0' }],
  ['api is MAJOR.MINOR', { api: '1.0' }, { api: '1.0.0' }],
  ['entry is a relative .js path', { entry: 'src/main.js' }, { entry: '../main.js' }],
  ['license is an SPDX id or LicenseRef-', { license: 'LicenseRef-Private' }, { license: 'MIT OR Apache-2.0' }],
  ['quotaGB is at most 60', { permissions: { ...MANIFESTS.importer.permissions, quotaGB: 60 } },
    { permissions: { ...MANIFESTS.importer.permissions, quotaGB: 61 } }],
  ['an importer may not ask for actions', { permissions: { write: ['samples'] } },
    { permissions: { write: ['samples'], actions: ['go'] } }],
  ['convert needs write', { permissions: { write: ['samples'], convert: true } }, { permissions: { convert: true } }],
  ['a secret has no default', { settings: [{ key: 's', type: 'secret', label: 'S' }] },
    { settings: [{ key: 's', type: 'secret', label: 'S', default: 'hunter2' }] }],
  ['only number fields can be switched off', { settings: [{ key: 'n', type: 'number', label: 'N', off: true }] },
    { settings: [{ key: 'n', type: 'text', label: 'N', off: true }] }],
  ['unknown manifest fields are refused', {}, { homepage: 'https://example.com' }],
];

for (const [name, good, bad] of NAMED) {
  test(`manifest: ${name}`, () => {
    assert.equal(manifest(withM(good)).valid, true, JSON.stringify(manifest(withM(good)).errors));
    assert.equal(manifest(withM(bad)).valid, false);
  });
}

test('manifest: a content pack has no entry, settings or permissions', () => {
  assert.equal(manifest(MANIFESTS.content).valid, true);
  assert.equal(manifest({ ...MANIFESTS.content, entry: 'main.js' }).valid, false);
  assert.equal(manifest({ ...MANIFESTS.content, permissions: { notify: true } }).valid, false);
  assert.equal(manifest({ ...MANIFESTS.content, settings: [] }).valid, false);
});

test('messages: v is 1 and t is known', () => {
  assert.equal(messages({ v: 1, t: 'bye' }).valid, true);
  assert.equal(messages({ v: 2, t: 'bye' }).valid, false);
  assert.equal(messages({ v: 1, t: 'hullo' }).valid, false);
});

test('messages: unknown fields are ignored (tolerant readers)', () => {
  assert.equal(messages({ v: 1, t: 'ping', n: 3, extra: { future: true } }).valid, true);
});

test('messages: a failed result needs an error, a good one may not carry one', () => {
  assert.equal(messages({ v: 1, t: 'result', id: 1, ok: false, error: { code: 'busy', message: 'x' } }).valid, true);
  assert.equal(messages({ v: 1, t: 'result', id: 1, ok: false }).valid, false);
  assert.equal(messages({ v: 1, t: 'result', id: 1, ok: true, error: { code: 'busy', message: 'x' } }).valid, false);
});

test('messages: convert reads from staging or from a granted handle, writes only to staging', () => {
  const c = (args) => messages({ v: 1, t: 'call', id: 1, method: 'convert', args }).valid;
  assert.equal(c({ src: 'h1', dst: 'o1:a.m4a', format: 'aac' }), true);
  assert.equal(c({ src: 'o1:raw/a.wav', dst: 'o1:a.m4a', format: 'aac' }), true);
  assert.equal(c({ src: 'h1', dst: 'h2', format: 'aac' }), false);
  assert.equal(c({ src: '/Volumes/x/a.wav', dst: 'o1:a.m4a', format: 'aac' }), false);
  assert.equal(c({ src: 'o1:../a.wav', dst: 'o1:a.m4a', format: 'aac' }), false);
});

test('messages: status text is at most 80 characters, log text at most 2048', () => {
  assert.equal(messages({ v: 1, t: 'status', state: 'ok', text: 'x'.repeat(80) }).valid, true);
  assert.equal(messages({ v: 1, t: 'status', state: 'ok', text: 'x'.repeat(81) }).valid, false);
  assert.equal(messages({ v: 1, t: 'log', level: 'info', text: 'x'.repeat(2048) }).valid, true);
  assert.equal(messages({ v: 1, t: 'log', level: 'info', text: 'x'.repeat(2049) }).valid, false);
});

test('messages: the proposal §3.5 and §3.7 exchanges validate', () => {
  const ex = [
    { v: 1, t: 'hello', api: '1.0', id: 'com.example.library-import', version: '0.1.0' },
    { v: 1, t: 'welcome', api: '1.0', rig: '2.0.0', grants: { read: [{ h: 'h1', label: 'Library … .pkg' }] },
      settings: { padSeconds: 60, halfMemoryAboveMb: 150 }, limits: { quotaGB: 40, chunk: 1048576 } },
    { v: 1, t: 'call', id: 1, method: 'importer.scan', args: { roots: ['h1'] } },
    { v: 1, t: 'call', id: 'a', method: 'fs.open', args: { h: 'h1' } },
    { v: 1, t: 'progress', state: 'scanning', done: 120, total: 862 },
    { v: 1, t: 'result', id: 1, ok: true, value: { items: [{ key: 'k1', name: 'Felt Piano', out: 'samples',
      bytes: 8.1e8 }, { key: 'k2', name: 'Warm Pad C', out: 'pads', bytes: 6.0e7 }] } },
    { v: 1, t: 'call', id: 2, method: 'importer.import', args: { keys: ['k1'], out: 'o1' } },
    { v: 1, t: 'call', id: 'b', method: 'out.begin', args: { out: 'o1', kind: 'samples', slug: 'felt-piano' } },
    { v: 1, t: 'call', id: 'c', method: 'out.write', args: { out: 'o1', path: 'raw/C3.wav', b64: 'AAAA' } },
    { v: 1, t: 'call', id: 'd', method: 'convert', args: { src: 'o1:raw/C3.wav', dst: 'o1:samples/C3.m4a',
      format: 'aac' } },
    { v: 1, t: 'call', id: 'e', method: 'out.commit', args: { out: 'o1', manifest: { instruments: [] } } },
    { v: 1, t: 'result', id: 'e', ok: true, value: { installed: 'felt-piano', rescanned: true } },
    { v: 1, t: 'result', id: 2, ok: true, value: { imported: 1, failed: 0 } },
    { v: 1, t: 'hello', api: '1.0', id: 'com.ryanmye.setflow', version: '1.0.0' },
    { v: 1, t: 'status', state: 'connecting', text: 'Connecting to 192.168.1.20' },
    { v: 1, t: 'call', id: 1, method: 'net.ws.open', args: { url: 'ws://192.168.1.20:5280/x' } },
    { v: 1, t: 'result', id: 1, ok: true, value: { sock: 's1' } },
    { v: 1, t: 'call', id: 2, method: 'rig.subscribe', args: { topics: ['song', 'snapshot'] } },
    { v: 1, t: 'event', name: 'net.ws.message', data: { sock: 's1', text: '<SetFlow: song "Way Maker", key B>' } },
    { v: 1, t: 'call', id: 3, method: 'rig.get', args: { what: 'library.index' } },
    { v: 1, t: 'call', id: 4, method: 'rig.act', args: { name: 'cueSong', args: ['song:abc'] } },
    { v: 1, t: 'call', id: 5, method: 'rig.act', args: { name: 'transposeBy', args: [-1] } },
    { v: 1, t: 'call', id: 6, method: 'rig.act', args: { name: 'scenes.go', args: [2] } },
    { v: 1, t: 'event', name: 'net.ws.closed', data: { sock: 's1' } },
    { v: 1, t: 'status', state: 'retrying', text: 'SetFlow lost; still playing' },
    { v: 1, t: 'call', id: 9, method: 'action.invoke', args: { name: 'next' } },
  ];
  for (const m of ex) assert.equal(messages(m).valid, true, `${JSON.stringify(m)} ${JSON.stringify(messages(m).errors)}`);
});
