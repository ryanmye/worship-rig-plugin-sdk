// The hello-play example and the SDK's `play` helper (API 1.1, spec/api.md §9.5), run against the fake host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPlugin, RigError, PLAY_CAPS, checkPlayEvents, checkPlayLevel } from '../examples/hello-play/rig-plugin.js';
import { setup, parseKey, brokenChord } from '../examples/hello-play/main.js';
import { validate, summarizePermissions } from '../tools/rigp.mjs';
import { FakeHost, tick } from './lib/fake-host.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('hello-play ships an exact copy of the SDK and validates', () => {
  const a = readFileSync(new URL('../sdk/js/rig-plugin.js', import.meta.url), 'utf8');
  const b = readFileSync(new URL('../examples/hello-play/rig-plugin.js', import.meta.url), 'utf8');
  assert.equal(a, b);
  const r = validate(join(ROOT, 'examples/hello-play'));
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
  const m = JSON.parse(readFileSync(join(ROOT, 'examples/hello-play/manifest.json'), 'utf8'));
  assert.ok(summarizePermissions(m).includes('Plays notes on your instruments (stops when you play or press Panic)'));
});

test('keys and the broken chord stay inside the caps', () => {
  assert.deepEqual(parseKey('Ebm'), { root: 3, minor: true });
  assert.deepEqual(parseKey('F#'), { root: 6, minor: false });
  assert.deepEqual(parseKey('nonsense'), { root: 0, minor: false });
  const ev = brokenChord('Am', 1);
  assert.deepEqual(ev.map((e) => e.note), [57, 60, 64, 69, 64, 60, 57]);
  assert.equal(checkPlayEvents(ev), null);
  assert.ok(ev.every((e) => e.vel <= PLAY_CAPS.velMax && e.at >= 1));
});

test('checkPlayEvents: the per-call caps', () => {
  const ok = { at: 0, note: 60, vel: 40, dur: 1 };
  assert.equal(checkPlayEvents([ok]), null);
  assert.equal(checkPlayEvents([]).code, 'invalid');
  assert.equal(checkPlayEvents(Array(65).fill(ok)).code, 'too-large');
  assert.equal(checkPlayEvents(Array(64).fill(ok)), null);
  assert.equal(checkPlayEvents([{ ...ok, place: 0 }, { ...ok, place: 15 }]), null);
  for (const bad of [{ ...ok, at: -1 }, { ...ok, note: 20 }, { ...ok, note: 109 }, { ...ok, note: 60.5 },
    { ...ok, vel: 0 }, { ...ok, vel: 97 }, { ...ok, dur: 0.01 }, { ...ok, dur: 61 }, { ...ok, x: 1 }, [1],
    { ...ok, place: -1 }, { ...ok, place: 16 }, { ...ok, place: 1.5 }, { ...ok, place: '1' }]) {
    assert.equal(checkPlayEvents([bad]).code, 'invalid', JSON.stringify(bad));
  }
});

function playHost() {
  const calls = [];
  const host = new FakeHost({
    autoWelcome: { api: '1.1', rig: '2.2.0', grants: { read: ['song'] } },
    methods: {
      'rig.subscribe': () => null,
      'rig.get': () => ({ id: 's1', name: 'Song', key: 'D', playKey: 'Ebm', tempo: 72 }),
      'play.start': (a) => { calls.push(['start', a]); return { now: 0, caps: { velMax: 96 } }; },
      'play.notes': (a) => { calls.push(['notes', a]); return { now: 0.2, queued: a.events.length }; },
      'play.level': (a) => { calls.push(['level', a]); return { level: a.level }; },
      'play.stop': () => { calls.push(['stop']); return null; },
    },
  });
  return { host, calls };
}

test('hello-play: the export starts a session once and plays in the song key', async () => {
  const { host, calls } = playHost();
  const rig = setup(createPlugin({ id: 'com.example.hello-play', version: '1.0.0', api: '1.1', channel: host.channel }));
  await rig.start();
  assert.equal(host.sent[0].api, '1.1');
  await rig.follow();
  const r1 = await host.call('action.invoke', { name: 'chord' });
  assert.equal(r1.ok, true);
  const r2 = await host.call('action.invoke', { name: 'chord' });
  assert.equal(r2.ok, true);
  assert.deepEqual(calls.map((c) => c[0]), ['start', 'notes', 'notes']);
  assert.deepEqual(calls[1][1].events.map((e) => e.note), [51, 54, 58, 63, 58, 54, 51]); // Eb minor from playKey
  assert.ok(calls[1][1].events[0].at >= 0.05);
  // Rig ended the session (the player played): the next press opens a new one
  host.send({ t: 'event', name: 'play.stopped', data: { reason: 'player' } });
  await tick(5);
  assert.equal(rig.play.now(), null);
  await host.call('action.invoke', { name: 'chord' });
  assert.deepEqual(calls.map((c) => c[0]), ['start', 'notes', 'notes', 'start', 'notes']);
  assert.deepEqual(host.invalid, []);
});

test('the play helper: local checks, now(), stop and events', async () => {
  const { host, calls } = playHost();
  const rig = createPlugin({ id: 'com.example.hello-play', version: '1.0.0', api: '1.1', channel: host.channel });
  await rig.start();
  assert.equal(rig.play.now(), null);
  const v = await rig.play.start();
  assert.equal(v.now, 0);
  const t = rig.play.now();
  assert.ok(t >= 0 && t < 0.5);
  // a bad call fails here, without a message to Rig
  const before = host.sent.length;
  await assert.rejects(rig.play.notes([{ at: 0, note: 60, vel: 120, dur: 1 }]),
    (e) => e instanceof RigError && e.code === 'invalid');
  await assert.rejects(rig.play.notes(Array(65).fill({ at: 0, note: 60, vel: 40, dur: 1 })),
    (e) => e.code === 'too-large');
  assert.equal(host.sent.length, before);
  const seen = [];
  const off = rig.play.on((name, data) => seen.push([name, data]));
  host.send({ t: 'event', name: 'play.player', data: { playing: true } });
  host.send({ t: 'event', name: 'play.released', data: { reason: 'song' } });
  await tick(5);
  assert.deepEqual(seen, [['play.player', { playing: true }], ['play.released', { reason: 'song' }]]);
  assert.ok(rig.play.now() !== null); // released keeps the session
  off();
  host.send({ t: 'event', name: 'play.player', data: { playing: false } });
  await tick(5);
  assert.equal(seen.length, 2);
  assert.equal(await rig.play.stop(), null);
  assert.equal(rig.play.now(), null);
  assert.deepEqual(calls.map((c) => c[0]), ['start', 'stop']);
  assert.deepEqual(host.invalid, []);
});

test('createPlugin defaults to api 1.0, so a 1.0 plugin is unchanged', async () => {
  const host = new FakeHost({ autoWelcome: {} });
  const rig = createPlugin({ id: 'com.example.x', version: '1.0.0', channel: host.channel });
  await rig.start();
  assert.equal(host.sent[0].api, '1.0');
});

test('API 1.3: a note may bring its own fade-in; an older plugin may not', async () => {
  const { host, calls } = playHost();
  const rig = createPlugin({ id: 'com.example.hello-play', version: '1.0.0', api: '1.3', channel: host.channel });
  await rig.start();
  await rig.play.start();
  const note = { at: 0, note: 60, vel: 40, dur: 5 };
  await rig.play.notes([{ ...note, fade: 4 }, { ...note, note: 62, place: 1, fade: 0 }]);
  assert.deepEqual(calls.at(-1)[1].events.map((e) => e.fade), [4, 0]);
  for (const fade of [-1, 8.1, '2', null, NaN]) {
    await assert.rejects(rig.play.notes([{ ...note, fade }]), (e) => e.code === 'invalid' && /fade is 0 to 8/.test(e.message));
  }
  assert.equal(checkPlayEvents([{ ...note, fade: 2 }]), null);
  assert.match(checkPlayEvents([{ ...note, fade: 2 }], '1.2').message, /fade needs plugin API 1\.3/);
  assert.equal(checkPlayEvents([note], '1.1'), null);
});

test('API 1.3: play.level moves the level of the plugin\'s own notes; checked here first', async () => {
  const { host, calls } = playHost();
  const rig = createPlugin({ id: 'com.example.hello-play', version: '1.0.0', api: '1.3', channel: host.channel });
  await rig.start();
  await rig.play.start();
  assert.deepEqual(await rig.play.level({ level: 0.3, secs: 20, place: 2, cut: 2500 }), { level: 0.3 });
  assert.deepEqual(calls.at(-1), ['level', { level: 0.3, secs: 20, place: 2, cut: 2500 }]);
  const n = host.sent.length;
  const ok = { level: 1, secs: 1 };
  for (const a of [{}, null, { ...ok, level: 1.6 }, { ...ok, level: -1 }, { ...ok, secs: 0.01 }, { ...ok, secs: 61 },
    { ...ok, place: 16 }, { ...ok, cut: 500 }, { ...ok, level: NaN }]) {
    await assert.rejects(rig.play.level(a), (e) => e.code === 'invalid', JSON.stringify(a));
  }
  assert.equal(host.sent.length, n);
  assert.match(checkPlayLevel(ok, '1.2').message, /needs plugin API 1\.3/);
});
