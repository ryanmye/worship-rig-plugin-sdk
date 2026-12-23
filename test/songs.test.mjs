// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// API 1.4 `songs` (spec/api.md §9.10): the format (the schema, checkSong and the vectors Rig's own tests run too), the
// SDK's rig.songs and rig.instruments over the fake host, rigp's rules, and the hello-songs example.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPlugin, checkSong, SONG_FORMAT, SONG_LIMITS, RigError } from '../sdk/js/rig-plugin.js';
import { compile } from '../tools/schema-lite.mjs';
import { checkManifest, summarizePermissions, validate } from '../tools/rigp.mjs';
import { MOOD, report, setup } from '../examples/hello-songs/main.js';
import { FakeHost, tick } from './lib/fake-host.mjs';
import { MANIFESTS, SONG } from './lib/fixtures.mjs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const VECTORS = JSON.parse(read('./lib/songs-vectors.json'));
const messages = JSON.parse(read('../spec/messages.schema.json'));
const fromPlugin = compile(messages, { entry: '#/$defs/fromPlugin' });
const M = MANIFESTS.songsIntegration;

test('the vectors: the schema and checkSong take what Rig takes and refuse what it refuses', () => {
  assert.ok(VECTORS.length > 60);
  for (const v of VECTORS) {
    const ok = !v.code;
    assert.equal(fromPlugin({ v: 1, t: 'call', id: 1, method: v.method, args: v.args }).valid, ok, `schema: ${v.why}`);
    // name, force and the rest of the call are the schema's and rig.songs.make's
    if (v.method !== 'songs.make' || !v.args.song || Object.keys(v.args).length > 2 || !v.args.name
      || typeof v.args.name !== 'string') continue;
    assert.equal(checkSong(v.args.song)?.code, v.code, `checkSong: ${v.why}`);
  }
  assert.equal(checkSong(SONG), null);
  assert.equal(checkSong(MOOD.song), null);
});

test('the format is the same in the SDK, the schema and the spec', () => {
  const D = messages.$defs;
  const place = D.songPlace.properties;
  const special = ['instrument', 'empty', 'muted', 'range', 'reach', 'fixedVelocity', 'params'];
  assert.deepEqual(Object.keys(place).filter((k) => !special.includes(k)).sort(), Object.keys(SONG_FORMAT.place).sort());
  assert.deepEqual(Object.keys(place.eq.properties).sort(), Object.keys(SONG_FORMAT.place.eq).sort());
  assert.deepEqual(D.songPlace.properties.velocity.enum, SONG_FORMAT.place.velocity);
  for (const [unit, rows] of Object.entries(SONG_FORMAT.fx)) {
    assert.deepEqual(Object.keys(D.songFx.properties[unit].properties), Object.keys(rows), unit);
  }
  assert.deepEqual(D.instrumentKind.enum, SONG_FORMAT.kinds);
  const api = read('../spec/api.md');
  const s = api.slice(api.indexOf('### 9.10'), api.indexOf('## 10. Events'));
  for (const w of [...Object.keys(place), ...SONG_FORMAT.kinds, ...Object.keys(SONG_FORMAT.fx)]) {
    assert.ok(s.includes(`\`${w}\``) || s.includes(`\`${w} {`) || s.includes(`${w} {`), `§9.10 doesn't say ${w}`);
  }
  assert.ok(s.includes('at most 2,000 characters') && SONG_LIMITS.notesMax === 2000);
});

test('rig.songs and rig.instruments send schema-valid calls, and refuse bad ones here', async () => {
  const seen = [];
  const host = new FakeHost({ autoWelcome: { api: '1.4', rig: '2.5.0' }, methods: {
    'songs.make': (a) => { seen.push(a); return { id: 'song_1', created: true, missing: [] }; },
    'songs.list': () => ({ songs: [{ id: 'song_1', name: 'Cavern', edited: false }], max: 64 }),
    'songs.read': (a) => ({ id: a.id, name: 'Cavern', edited: true, song: SONG }),
    'songs.remove': () => null,
    'instruments.find': (a) => { seen.push(a); return { instruments: [], more: false }; },
  } });
  const rig = createPlugin({ id: M.id, version: '0.1.0', api: '1.4', channel: host.channel });
  await rig.start();
  assert.equal((await rig.songs.make('Cavern', SONG)).id, 'song_1');
  assert.deepEqual(seen.pop(), { name: 'Cavern', song: SONG });
  await rig.songs.make('Cavern', SONG, { force: true });
  assert.equal(seen.pop().force, true);
  assert.equal((await rig.songs.list()).max, 64);
  const got = await rig.songs.read('song_1');
  await rig.songs.make('Cavern', got.song);
  assert.equal(await rig.songs.remove('song_1'), null);
  await rig.instruments.find({ kind: 'plucked', limit: 3 });
  assert.deepEqual(seen.pop(), { kind: 'plucked', limit: 3 });
  await rig.instruments.find();
  assert.deepEqual(host.invalid, []);
  const n = host.sent.length;
  const refused = (code) => (e) => e instanceof RigError && e.code === code;
  await assert.rejects(rig.songs.make('', SONG), refused('invalid'));
  await assert.rejects(rig.songs.make('x', { places: [] }), refused('invalid'));
  await assert.rejects(rig.songs.make('x', { places: Array(17).fill(SONG.places[0]) }), refused('too-large'));
  await assert.rejects(rig.songs.read(), refused('invalid'));
  await assert.rejects(rig.songs.remove(''), refused('invalid'));
  await assert.rejects(rig.instruments.find({ kind: 'kazoo' }), refused('invalid'));
  await assert.rejects(rig.instruments.find({ limit: 51 }), refused('invalid'));
  assert.equal(host.sent.length, n, 'nothing was sent');
});

test('the SDK paces both kinds of call under Rig\'s buckets', async () => {
  const at = [];
  const host = new FakeHost({ autoWelcome: { api: '1.4', rig: '2.5.0' }, methods: {
    'songs.make': () => { at.push(performance.now()); return { id: 'song_1', created: false, missing: [] }; } } });
  const rig = createPlugin({ id: M.id, version: '0.1.0', api: '1.4', channel: host.channel });
  await rig.start();
  await Promise.all(Array.from({ length: SONG_LIMITS.sdkWriteBurst + 1 }, () => rig.songs.make('A', MOOD.song)));
  assert.ok(at.at(-1) - at[0] > 400, 'the fourth waited its turn');
  assert.ok(SONG_LIMITS.sdkWritePerSecond < SONG_LIMITS.writePerSecond && SONG_LIMITS.sdkReadBurst < SONG_LIMITS.readBurst);
});

test('rigp: songs needs API 1.4 and Rig 2.5, on an integration', () => {
  assert.deepEqual(checkManifest(M).errors, []);
  assert.ok(checkManifest({ ...M, api: '1.3' }).errors.includes('/permissions/songs: needs "api": "1.4"'));
  assert.ok(checkManifest({ ...M, minRig: '2.4.0' }).errors.some((e) => /API 1\.4 needs Worship Rig 2\.5\.0/.test(e)));
  const schema = compile(JSON.parse(read('../spec/manifest.schema.json')));
  assert.equal(schema(M).valid, true);
  assert.equal(schema({ ...M, permissions: { songs: false } }).valid, false);
  assert.equal(schema({ ...MANIFESTS.importer, permissions: { ...MANIFESTS.importer.permissions, songs: true } }).valid, false);
  assert.ok(summarizePermissions(M).includes('Adds its own songs to your library, and sees which instruments you have'));
});

test('hello-songs: makes its song, says what is missing, and leaves the user\'s changes alone until asked', async () => {
  assert.deepEqual(validate(fileURLToPath(new URL('../examples/hello-songs', import.meta.url))).errors, []);
  assert.deepEqual(JSON.parse(JSON.stringify(MOOD)), MOOD, 'a mood is plain JSON');
  const lib = { songs: [], edited: false };
  let panel = null;
  const host = new FakeHost({ autoWelcome: { api: '1.4', rig: '2.5.0' }, methods: {
    'panel.set': (a) => { panel = a.items; return null; },
    'songs.list': () => ({ songs: lib.songs.map((s) => ({ ...s, edited: lib.edited })), max: 64 }),
    'songs.make': (a) => {
      if (lib.edited && a.force !== true) throw new RigError('edited', 'the user has changed it');
      lib.edited = false;
      lib.songs = [{ id: 'song_1', name: a.name }];
      return { id: 'song_1', created: true, missing: [{ place: 1, wanted: { name: 'Alto Flute' },
        used: { id: 'synth:glass-pad', name: 'Glass Pad', kind: 'pad', by: 'id' } }] };
    },
  } });
  const rig = setup(createPlugin({ id: 'com.example.hello-songs', version: '1.0.0', api: '1.4', channel: host.channel }));
  await rig.start();
  await rig.showPanel();
  const press = async (id) => { // until the panel is drawn again (the SDK paces panel.set)
    const was = panel;
    host.send({ t: 'event', name: 'panel.input', data: { id, value: true } });
    for (let i = 0; i < 200 && panel === was; i++) await tick(10);
  };
  const by = (id) => panel.find((x) => x.id === id);
  assert.equal(by('make').label, 'Add it to my library');
  await press('make');
  assert.match(by('status').text, /^Alto Flute isn't here: Glass Pad plays its part$/);
  assert.equal(by('make').label, 'Update it');
  lib.edited = true;
  await press('make');
  assert.match(by('status').text, /stays yours/);
  assert.equal(by('make').disabled, true);
  assert.equal(lib.edited, true);
  await press('force');
  assert.equal(lib.edited, false);
  assert.equal(by('force'), undefined);
  assert.equal(report({ id: null, missing: [] }), 'None of its instruments are here.');
  assert.deepEqual(host.invalid, []);
});
