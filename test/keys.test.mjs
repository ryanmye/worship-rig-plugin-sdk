// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// API 1.7: `keys` (spec/api.md §9.13), and `away` and `room` of `play` (§9.5): the rigp rules, and what the SDK sends and refuses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkManifest, summarizePermissions } from '../tools/rigp.mjs';
import { checkPlayLevel, createPlugin } from '../sdk/js/rig-plugin.js';
import { FakeHost } from './lib/fake-host.mjs';
import { MANIFESTS } from './lib/fixtures.mjs';

const K = MANIFESTS.keysIntegration;

test('rigp: keys needs API 1.7 and Rig 2.9, and never goes with net', () => {
  assert.deepEqual(checkManifest(K).errors, []);
  assert.ok(checkManifest({ ...K, api: '1.6' }).errors.includes('/permissions/keys: needs "api": "1.7"'));
  assert.match(checkManifest({ ...K, minRig: '2.8.0' }).errors.join(), /API 1\.7 needs Worship Rig 2\.9\.0/);
  const net = [{ proto: 'https', host: 'api.example.com', port: 443, scope: 'internet' }];
  assert.ok(checkManifest({ ...K, permissions: { ...K.permissions, net } }).errors.includes('/permissions/keys: not together with net'));
  assert.ok(summarizePermissions(K).some((l) => /^Hears the notes you play/.test(l)));
});

async function started(api) {
  const calls = [];
  const host = new FakeHost({ autoWelcome: { api: '1.7', rig: '2.9.0' }, methods: {
    'keys.listen': (a) => { calls.push(['listen', a]); return { listening: a.on, now: 0 }; },
    'play.start': (a) => { calls.push(['start', a]); return { now: 0, caps: { room: true } }; },
    'play.level': (a) => { calls.push(['level', a]); return { level: a.level }; },
  } });
  const rig = createPlugin({ id: K.id, version: K.version, api, channel: host.channel });
  await rig.start();
  return { host, rig, calls };
}

test('SDK: rig.keys listens, hands over the notes, and says when to forget', async () => {
  const { host, rig, calls } = await started('1.7');
  const heard = [];
  rig.keys.onNotes((d) => heard.push(d.notes.map((n) => n.note)));
  const off = rig.keys.onForget((why) => heard.push(why));
  assert.deepEqual(await rig.keys.listen(true), { listening: true, now: 0 });
  host.send({ v: 1, t: 'event', name: 'keys.notes', data: { now: 2, playing: false, notes: [{ note: 60, vel: 70, at: 0.5, dur: 1 }] } });
  host.send({ v: 1, t: 'event', name: 'keys.forget', data: { reason: 'panic' } });
  await new Promise((r) => setTimeout(r, 5));
  off();
  host.send({ v: 1, t: 'event', name: 'keys.forget', data: { reason: 'song' } });
  await rig.keys.listen();
  assert.deepEqual(heard, [[60], 'panic']);
  assert.deepEqual(calls, [['listen', { on: true }], ['listen', { on: false }]]);
  assert.deepEqual(host.invalid, []);
});

test('SDK: play.start away and play.level room, from API 1.7 and in range', async () => {
  const { rig, calls, host } = await started('1.7');
  await rig.play.start({ away: 0.4 });
  await rig.play.start();
  assert.deepEqual(calls, [['start', { away: 0.4 }], ['start', {}]]);
  for (const away of [0, 6, '1']) await assert.rejects(rig.play.start({ away }), { code: 'invalid' });
  assert.equal(checkPlayLevel({ level: 1, secs: 1, room: 0.5 }), null);
  assert.equal(checkPlayLevel({ level: 1, secs: 1, room: 2 })?.code, 'invalid');
  assert.match(checkPlayLevel({ level: 1, secs: 1, room: 0.5 }, '1.6').message, /API 1\.7/);
  assert.deepEqual(host.invalid, []);
  const old = await started('1.6');
  await assert.rejects(old.rig.play.start({ away: 1 }), /API 1\.7/);
});
