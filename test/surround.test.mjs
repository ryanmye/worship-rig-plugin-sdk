// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
// API 1.4 (spec/api.md §9.11): places round the listener, the Surround switch, and examples/hello-surround.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FakeHost, tick } from './lib/fake-host.mjs';
import { DISTANCES, SURROUND_LIMITS, SURROUND_MODES, validatePanelItems, checkPlayEvents, checkPlaySpots, checkPosition,
  checkSoundArgs, createPlugin } from '../sdk/js/rig-plugin.js';
import { FAR, NEAR, SPOTS, round, setup, words } from '../examples/hello-surround/main.js';

const schema = JSON.parse(readFileSync(new URL('../spec/messages.schema.json', import.meta.url), 'utf8'));
const invalid = (e) => e.code === 'invalid';

test('a position: the limits the schema has, and the words for a distance', () => {
  for (const ok of [{ az: 0 }, { az: -180, el: -30, dist: 2, width: 0 }, { az: 180, el: 75, dist: 60, width: 120 },
    ...Object.keys(DISTANCES).map((dist) => ({ az: 10, dist }))]) assert.equal(checkPosition(ok), null, JSON.stringify(ok));
  for (const bad of [{}, null, [], 'around', { az: 181 }, { az: '0' }, { az: NaN }, { az: 0, el: 76 }, { az: 0, el: -31 },
    { az: 0, dist: 1.9 }, { az: 0, dist: 61 }, { az: 0, dist: 'close' }, { az: 0, dist: 'toString' }, { az: 0, width: 121 },
    { az: 0, width: -1 }, { az: 0, id: 'x' }]) assert.equal(typeof checkPosition(bad), 'string', JSON.stringify(bad));
  const p = schema.$defs.position.properties;
  assert.deepEqual([p.el.minimum, p.el.maximum, p.width.maximum],
    [SURROUND_LIMITS.elMin, SURROUND_LIMITS.elMax, SURROUND_LIMITS.widthMax]);
  assert.deepEqual(p.dist.anyOf[0].enum, Object.keys(DISTANCES));
  assert.deepEqual([p.dist.anyOf[1].minimum, p.dist.anyOf[1].maximum], [SURROUND_LIMITS.distMin, SURROUND_LIMITS.distMax]);
  const a = schema.$defs['args.play.spots'].properties;
  assert.deepEqual([a.spots.maxItems, a.secs.minimum, a.secs.maximum],
    [SURROUND_LIMITS.spotsMax, SURROUND_LIMITS.secMin, SURROUND_LIMITS.secMax]);
  assert.deepEqual(schema.$defs['args.surround.set'].properties.mode.enum, [...SURROUND_MODES]);
});

test('play.spots, spot and pos are checked before they are sent, and need api 1.4', () => {
  assert.equal(checkPlaySpots([{ id: 'a', az: 0 }, { id: 'b', az: 90 }], 20), null);
  for (const [spots, secs] of [[[]], [undefined], [[{ az: 0 }]], [[{ id: 'A', az: 0 }]], [[{ id: 'a' }]],
    [[{ id: 'a', az: 0 }, { id: 'a', az: 9 }]], [[{ id: 'a', az: 0 }], 0.5], [[{ id: 'a', az: 0 }], 121]]) {
    assert.equal(checkPlaySpots(spots, secs)?.code, 'invalid', JSON.stringify(spots));
  }
  const many = Array.from({ length: 17 }, (_, i) => ({ id: `s${i}`, az: 0 }));
  assert.equal(checkPlaySpots(many).code, 'too-large');
  assert.equal(checkPlaySpots(many.slice(1)), null);
  assert.equal(checkPlaySpots([{ id: 'a', az: 0 }], undefined, '1.3').code, 'invalid');

  const ev = { at: 0, note: 60, vel: 50, dur: 1, spot: 'left' };
  assert.equal(checkPlayEvents([ev]), null);
  assert.equal(checkPlayEvents([ev], '1.3').code, 'invalid');
  assert.equal(checkPlayEvents([{ ...ev, spot: 'Left!' }]).code, 'invalid');

  assert.equal(checkSoundArgs('play', { id: 'rain', pos: 'around' }), null);
  assert.equal(checkSoundArgs('set', { id: 'rain', pos: { az: 20 }, secs: 9 }), null);
  assert.equal(checkSoundArgs('play', { id: 'rain', pos: 'around' }, '1.3').code, 'invalid');
  assert.equal(checkSoundArgs('play', { id: 'rain', pos: 'behind' }).code, 'invalid');
  assert.equal(checkSoundArgs('set', { id: 'rain', pos: { az: 0 }, secs: 0 }).code, 'invalid');
});

test('the panel item is Rig\'s own: nothing but an id', () => {
  assert.equal(validatePanelItems([{ type: 'surround' }]), null);
  assert.equal(validatePanelItems([{ type: 'surround', id: 's' }]), null);
  assert.equal(validatePanelItems([{ type: 'surround', value: 'off' }])?.code, 'invalid');
});

/** A host with Surround (mode) or, with undefined, one that can't. */
function host(mode) {
  const calls = [];
  const h = new FakeHost({
    autoWelcome: { api: '1.4', rig: '2.5.0', grants: { read: [] } },
    methods: {
      'panel.set': (a) => { calls.push(['panel', a.items]); return null; },
      'panel.update': (a) => { calls.push(['update', a]); return null; },
      'play.start': () => { calls.push(['start']); return { now: 0, caps: { velMax: 96, ...(mode ? { surround: { mode, spots: 16 } } : {}) } }; },
      'play.spots': (a) => { calls.push(['spots', a]); return { spots: 5 }; },
      'play.notes': (a) => { calls.push(['notes', a.events]); return { now: 0.1, queued: a.events.length }; },
      'surround.set': (a) => { calls.push(['set', a]); return { mode: a.mode }; },
    },
  });
  return { h, calls, of: (k) => calls.filter((c) => c[0] === k).map((c) => c[1]) };
}
const plugin = (h) => createPlugin({ id: 'com.example.hello-surround', version: '1.0.0', api: '1.4', channel: h.channel });

test('hello-surround: spots first, a note in each, and one that comes closer', async () => {
  const { h, of } = host('headphones');
  const rig = setup(plugin(h));
  await rig.start();
  await rig.draw();
  assert.equal(of('panel')[0][0].type, 'surround');
  h.send({ t: 'event', name: 'panel.input', data: { id: 'round' } });
  await tick(30);
  assert.deepEqual(of('spots')[0].spots.map((s) => s.id), [...SPOTS.map((s) => s.id), FAR.id]);
  assert.deepEqual(of('notes')[0].map((e) => e.spot), SPOTS.map((s) => s.id));
  h.send({ t: 'event', name: 'panel.input', data: { id: 'closer' } });
  await tick(30);
  assert.deepEqual(of('spots')[1], { spots: [NEAR], secs: 20 });
  assert.equal(of('notes')[1][0].spot, 'closer');
  h.send({ t: 'event', name: 'surround.changed', data: { mode: 'speakers' } });
  await tick(10);
  assert.equal(of('update').at(-1).props?.text ?? of('update').at(-1).text, words('speakers'));
  assert.deepEqual(await rig.surround.set('off'), { mode: 'off' });
  await assert.rejects(rig.surround.set('quad'), invalid);
  assert.equal(of('set').length, 1, 'a wrong mode is not sent');
});

test('hello-surround on a Rig without Surround: the same notes, no spots', async () => {
  const { h, of } = host(undefined);
  const rig = setup(plugin(h));
  await rig.start();
  h.send({ t: 'event', name: 'panel.input', data: { id: 'round' } });
  await tick(30);
  assert.equal(of('spots').length, 0);
  assert.deepEqual(of('notes')[0].map((e) => [e.note, e.spot]), round(0).map((e) => [e.note, undefined]));
});

test('rig.sounds sends pos and secs', async () => {
  const sent = [];
  const h = new FakeHost({ autoWelcome: { api: '1.4', rig: '2.5.0', grants: {} }, methods: {
    'sounds.play': (a) => { sent.push(a); return { duration: 60, loop: true }; },
    'sounds.set': (a) => { sent.push(a); return { playing: true }; } } });
  const rig = plugin(h);
  await rig.start();
  await rig.sounds.play('rain', { pos: 'around' });
  await rig.sounds.set('car', { pos: { az: 60, dist: 'far' }, secs: 12 });
  assert.deepEqual(sent, [{ id: 'rain', pos: 'around' }, { id: 'car', pos: { az: 60, dist: 'far' }, secs: 12 }]);
});
