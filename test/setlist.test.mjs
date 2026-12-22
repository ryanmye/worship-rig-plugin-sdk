// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// API 1.1 `setlist` (spec/api.md §9.7): the SDK's rig.setlist helper and checkSetlist, over the fake host (which
// checks every message against messages.schema.json), plus rigp's permission rules and catalogue words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPlugin, checkSetlist, SETLIST_LIMITS, RigError, API_VERSION, DEFAULT_API, METHODS }
  from '../sdk/js/rig-plugin.js';
import { checkManifest, summarizePermissions } from '../tools/rigp.mjs';
import { FakeHost } from './lib/fake-host.mjs';
import { MANIFESTS } from './lib/fixtures.mjs';

test('the SDK knows API 1.2 and the setlist methods; plugins still say 1.0 unless told', () => {
  assert.equal(API_VERSION, '1.2');
  assert.equal(DEFAULT_API, '1.0');
  assert.equal(METHODS['setlist.set'], 'plugin');
  assert.equal(METHODS['setlist.undo'], 'plugin');
});

test('checkSetlist: catches malformed calls before a round trip', () => {
  assert.equal(checkSetlist({ name: 'Sunday', items: [{ song: 'a', key: 'G' }, { song: 'b' }], hands: 'follow' }), null);
  assert.equal(checkSetlist({ name: 'Empty', items: [] }), null);
  const bad = [
    [{ items: [] }, 'invalid'],
    [{ name: '  ', items: [] }, 'invalid'],
    [{ name: 'x', items: {} }, 'invalid'],
    [{ name: 'x', items: [], select: true }, 'invalid'],
    [{ name: 'x', items: [], hands: 'both' }, 'invalid'],
    [{ name: 'x', items: [{ song: 'a', key: 'G major' }] }, 'invalid'],
    [{ name: 'x', items: [{ song: 'a', key: 'G' }, { song: 'a', key: 'A' }] }, 'invalid'],
    [{ name: 'x', items: [{ song: 'a', sounds: 1 }] }, 'invalid'],
    [{ name: 'x', items: Array.from({ length: SETLIST_LIMITS.items + 1 }, () => ({ song: 'a' })) }, 'too-large'],
  ];
  for (const [args, code] of bad) assert.equal(checkSetlist(args)?.code, code, JSON.stringify(args).slice(0, 60));
});

test('rig.setlist.set / undo send schema-valid calls and return Rig\'s answers', async () => {
  const seen = [];
  const host = new FakeHost({ autoWelcome: {}, methods: {
    'setlist.set': (a) => { seen.push(['set', a]); return { id: 'set:9', created: true, songs: a.items.length, keys: 1 }; },
    'setlist.undo': (a) => { seen.push(['undo', a]); return { undone: true }; },
  } });
  const rig = createPlugin({ id: 'org.example.planner', version: '0.1.0', api: '1.1', channel: host.channel });
  await rig.start();
  const r = await rig.setlist.set({ name: 'Sunday', items: [{ song: 's1', key: 'Bb' }, { song: 's2' }] });
  assert.deepEqual(r, { id: 'set:9', created: true, songs: 2, keys: 1 });
  assert.deepEqual(await rig.setlist.undo(), { undone: true });
  assert.deepEqual(seen.map((x) => x[0]), ['set', 'undo']);
  await assert.rejects(rig.setlist.set({ name: 'x', items: [{ song: 's1', key: 'H' }] }),
    (e) => e instanceof RigError && e.code === 'invalid');
  assert.equal(seen.length, 2, 'a malformed call never reaches Rig');
  assert.deepEqual(host.invalid, [], 'every message matched the schema');
});

test('rigp: setlist needs api 1.1 and minRig 2.2.0; the catalogue says what it does', () => {
  assert.deepEqual(checkManifest(MANIFESTS.planner).errors, []);
  const old = { ...MANIFESTS.planner, api: '1.0' };
  assert.ok(checkManifest(old).errors.includes('/permissions/setlist: needs "api": "1.1"'));
  const early = { ...MANIFESTS.planner, minRig: '2.1.0' };
  assert.ok(checkManifest(early).errors.some((e) => /setlist needs Worship Rig 2\.2\.0/.test(e)));
  assert.ok(summarizePermissions(MANIFESTS.planner).includes('Builds setlists from your library and sets those songs\' keys'));
});
