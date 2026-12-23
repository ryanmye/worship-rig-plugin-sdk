// API 1.2 `sounds` (spec/api.md §9.9): the rigp rules, the schemas, the SDK's helper against the fake host, and the
// hello-sounds example (its recordings are made here: this repository holds no audio).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkManifest, validate, summarizePermissions, sniffSound, catalogueAdd, CATALOGUE_LARGE_MAX }
  from '../tools/rigp.mjs';
import { compile } from '../tools/schema-lite.mjs';
import { createPlugin, SOUND_LIMITS, checkSoundArgs } from '../sdk/js/rig-plugin.js';
import { setup } from '../examples/hello-sounds/main.js';
import { makeSounds, wav } from '../examples/hello-sounds/make-sounds.mjs';
import { FakeHost } from './lib/fake-host.mjs';
import { MANIFESTS } from './lib/fixtures.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const EXAMPLE = join(ROOT, 'examples/hello-sounds');
const schema = compile(JSON.parse(readFileSync(join(ROOT, 'spec/manifest.schema.json'), 'utf8')));
const W = MANIFESTS.soundsIntegration;
const only = (s) => ({ ...W, sounds: [{ ...W.sounds[0], ...s }] });
const event = (name, data = {}) => ({ v: 1, t: 'event', name, data });
const tick = () => new Promise((r) => setTimeout(r, 5));

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'rigp-sounds-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(EXAMPLE, dir, { recursive: true, filter: (p) => !p.includes('hello-sounds/sounds') });
  return dir;
}

test('rigp: sounds on an integration, API 1.2 and Rig 2.3; its rules in their exact words', () => {
  assert.deepEqual(checkManifest(W).errors, []);
  assert.deepEqual(checkManifest({ ...W, sounds: undefined }).errors, [], 'only the user\'s own');
  for (const [m, want] of [
    [{ ...W, api: '1.1' }, '/permissions/sounds: needs "api": "1.2"'],
    [{ ...W, permissions: {} }, '/sounds: needs "permissions": { "sounds": true }'],
    [{ ...W, minRig: '2.2.0' }, '/minRig: sounds needs Worship Rig 2.3.0 or later'],
    [{ ...W, sounds: [W.sounds[0], W.sounds[0]] }, '/sounds/1/id: "rain" is used twice'],
  ]) assert.ok(checkManifest(m).errors.includes(want), `${want}\n${checkManifest(m).errors.join('\n')}`);
  assert.match(checkManifest(only({ credit: undefined })).warnings.join('\n'), /"rain" has no credit/);
  assert.ok(summarizePermissions(W).includes('Plays its own sounds, and sounds you add to it'));
});

test('up to 32 sounds below API 1.3, 64 below 1.6, 320 from it', () => {
  const list = (n) => Array.from({ length: n }, (_, i) => ({ ...W.sounds[0], id: `s${i}` }));
  assert.deepEqual(checkManifest({ ...W, sounds: list(32) }).errors, []);
  assert.ok(checkManifest({ ...W, sounds: list(33) }).errors.includes('/sounds: at most 32 below API 1.3 (it lists 33)'));
  assert.deepEqual(checkManifest({ ...W, api: '1.3', minRig: '2.4.0', sounds: list(64) }).errors, []);
  assert.ok(checkManifest({ ...W, api: '1.5', minRig: '2.6.0', sounds: list(65) }).errors
    .includes('/sounds: at most 64 below API 1.6 (it lists 65)'));
  assert.deepEqual(checkManifest({ ...W, api: '1.6', minRig: '2.8.0', sounds: list(320) }).errors, []);
  assert.equal(schema({ ...W, sounds: list(321) }).valid, false);
});

test('a manifest is at most 64 KiB, 192 KiB from API 1.6', (t) => {
  const dir = folder(t);
  const write = (m, pad) => writeFileSync(join(dir, 'manifest.json'), JSON.stringify(m).padEnd(pad));
  const says = () => validate(join(dir, 'manifest.json')).errors.join('\n');
  write({ ...W, api: '1.6', minRig: '2.8.0' }, 192 << 10);
  assert.doesNotMatch(says(), /KiB/);
  write({ ...W, api: '1.6', minRig: '2.8.0' }, (192 << 10) + 1);
  assert.match(says(), /manifest\.json: 196609 bytes; Rig takes at most 192 KiB/);
  write(W, (64 << 10) + 1);
  assert.match(says(), /manifest\.json: 65537 bytes; Rig takes at most 64 KiB below API 1\.6/);
});

test('schema: what a sound may be', () => {
  assert.equal(schema(W).valid, true);
  for (const bad of [{ id: 'Rain' }, { id: 'u-rain' }, { id: '-x' }, { id: 'x'.repeat(33) }, { file: 'rain.ogg' },
    { file: '../rain.wav' }, { label: '' }, { label: 'x'.repeat(65) }, { gain: 1.1 }, { gain: -1 }, { loop: 'yes' },
    { credit: 'x'.repeat(201) }, { path: '/x' }]) {
    assert.equal(schema(only(bad)).valid, false, JSON.stringify(bad));
  }
  assert.equal(schema(only({ file: 'A/Rain 2.WAV' })).valid, true);
  assert.equal(schema({ ...W, sounds: [] }).valid, false);
  assert.equal(schema({ ...W, permissions: { sounds: false } }).valid, false);
  assert.equal(schema({ ...MANIFESTS.importer, sounds: W.sounds }).valid, false, 'not an importer\'s');
});

test('validate: the files are there, are what their names say, and fit', (t) => {
  const dir = folder(t);
  assert.ok(validate(dir).errors.includes('/sounds/0/file: sounds/wind.wav is not a file here'));
  makeSounds(dir);
  assert.deepEqual(validate(dir).errors, []);
  writeFileSync(join(dir, 'sounds/bell.wav'), 'a bell');
  assert.match(validate(dir).errors.join(), /bell\.wav is not a recording Rig can play/);
  writeFileSync(join(dir, 'sounds/bell.wav'), Buffer.from('fLaC    '));
  assert.match(validate(dir).errors.join(), /bell\.wav is a flac file/);
  writeFileSync(join(dir, 'sounds/bell.wav'), wav(0.1, () => 0));
  truncateSync(join(dir, 'sounds/bell.wav'), 60 << 20);
  assert.deepEqual(validate(dir).errors, [], 'a declared sound may be 60 MiB');
  truncateSync(join(dir, 'sounds/bell.wav'), 65 << 20);
  assert.match(validate(dir).errors.join(), /bell\.wav: 65\.0 MiB; Rig takes at most 64 MiB a file here/);
  writeFileSync(join(dir, 'sounds/bell.wav'), wav(0.1, () => 0));
  writeFileSync(join(dir, 'other.bin'), '');
  truncateSync(join(dir, 'other.bin'), 33 << 20);
  assert.match(validate(dir).errors.join(), /other\.bin: 33\.0 MiB; Rig takes at most 32 MiB/);
});

test('sniffSound knows each kind; a catalogue takes no zip over its largest', (t) => {
  const b = (s) => Buffer.from(s, 'latin1');
  assert.deepEqual(['RIFF1234WAVE', 'FORM1234AIFF', 'caff', 'fLaC', '1234ftypM4A ', 'ID3', '\xff\xfb', '\xff\xf1', 'OggS']
    .map((s) => sniffSound(b(s))), ['wav', 'aiff', 'caf', 'flac', 'm4a', 'mp3', 'mp3', 'aac', null]);
  const dir = mkdtempSync(join(tmpdir(), 'rigp-big-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const zip = join(dir, 'big.zip');
  writeFileSync(zip, '');
  truncateSync(zip, CATALOGUE_LARGE_MAX + 1);
  const r = catalogueAdd(join(dir, 'index.json'), { zip, url: 'https://x.example/big.zip' });
  assert.match(r.errors.join(), /the catalogue takes at most 160 MiB/);
});

async function started(methods) {
  const host = new FakeHost({ methods, autoWelcome: { api: '1.2', rig: '2.3.0' } });
  const rig = createPlugin({ id: 'org.example.weather', version: '0.1.0', api: '1.2', channel: host.channel });
  await rig.start();
  return { host, rig };
}

test('SDK: rig.sounds sends what was asked, checks it first, and hears the events', async () => {
  const got = [];
  const methods = Object.fromEntries(['play', 'set', 'stop', 'remove', 'import', 'list'].map((k) => [`sounds.${k}`,
    (a) => { got.push([k, a]); return k === 'play' ? { duration: 6, loop: true } : null; }]));
  const { host, rig } = await started(methods);
  assert.deepEqual(await rig.sounds.play('rain', { gain: 0.5, fade: 4, junk: 1 }), { duration: 6, loop: true });
  await rig.sounds.play('hit');
  await rig.sounds.set('rain', { gain: 0.2, room: 0.1 });
  await rig.sounds.stop('rain', { fade: 8 });
  await rig.sounds.stop({ fade: 1 });
  await rig.sounds.stop();
  await rig.sounds.import();
  await rig.sounds.remove('u-1');
  assert.deepEqual(got, [['play', { id: 'rain', gain: 0.5, fade: 4 }], ['play', { id: 'hit' }],
    ['set', { id: 'rain', gain: 0.2, room: 0.1 }], ['stop', { id: 'rain', fade: 8 }], ['stop', { fade: 1 }], ['stop', {}],
    ['import', {}], ['remove', { id: 'u-1' }]]);
  for (const bad of [() => rig.sounds.play(), () => rig.sounds.play('Rain'), () => rig.sounds.play('rain', { gain: 2 }),
    () => rig.sounds.set('rain', {}), () => rig.sounds.set('rain', { gain: NaN }), () => rig.sounds.stop('rain', { fade: 31 }),
    () => rig.sounds.play('rain', { loop: 1 })]) {
    await assert.rejects(bad(), { code: 'invalid' });
  }
  assert.equal(got.length, 8, 'a refused call is not sent');
  assert.equal(checkSoundArgs('stop', {}), null);
  const seen = [];
  rig.sounds.onChanged(() => seen.push('changed'));
  rig.sounds.onEnded((id, why) => seen.push([id, why]));
  const off = rig.sounds.onStopped((why) => seen.push(why));
  host.send(event('sounds.changed'));
  host.send(event('sounds.ended', { id: 'hit', reason: 'end' }));
  host.send(event('sounds.stopped', { reason: 'panic' }));
  await tick();
  off();
  host.send(event('sounds.stopped', { reason: 'player' }));
  await tick();
  assert.deepEqual(seen, ['changed', ['hit', 'end'], 'panic']);
});

test('SDK: plays past the pace wait their turn, in order, instead of meeting Rig\'s bucket', async () => {
  const at = [];
  const { rig } = await started({ 'sounds.play': (a) => { at.push([a.id, performance.now()]); return null; } });
  const n = SOUND_LIMITS.sdkPlayBurst + 2;
  const t0 = performance.now();
  await Promise.all(Array.from({ length: n }, (_, i) => rig.sounds.play(`s${i}`)));
  assert.deepEqual(at.map((x) => x[0]), Array.from({ length: n }, (_, i) => `s${i}`));
  assert.ok(at[n - 1][1] - t0 > 400, 'the last two waited');
});

test('the example: one toggle per sound, the level, the user\'s own, and what Rig stopped', async () => {
  let playing = new Set();
  let own = [];
  const panels = [];
  const calls = [];
  const { host, rig } = await started({
    'panel.set': (a) => { panels.push(a.items); return null; },
    'sounds.list': () => ({ sounds: [{ id: 'wind', label: 'Wind', user: false }, ...own]
      .map((s) => ({ ...s, playing: playing.has(s.id) })), used: 0, quota: 1, maxPlaying: 6 }),
    'sounds.play': (a) => { calls.push(a); playing.add(a.id); return { duration: 6, loop: true }; },
    'sounds.set': (a) => { calls.push(a); return { playing: true }; },
    'sounds.stop': (a) => { playing.delete(a.id); return null; },
    'sounds.import': () => { own = [{ id: 'u-1', label: 'Sea', user: true }]; return null; },
  });
  const app = setup(rig);
  await app.refresh();
  const shown = () => panels.at(-1).filter((i) => i.type === 'toggle').map((i) => [i.label, i.value]);
  assert.deepEqual(shown(), [['Wind', false]]);
  host.send(event('panel.input', { id: 's_wind', value: true }));
  await tick();
  assert.deepEqual([calls[0], shown()], [{ id: 'wind', gain: 0.6 }, [['Wind', true]]]);
  host.send(event('panel.input', { id: 'level', value: 0.3 }));
  await tick();
  assert.deepEqual(calls[1], { id: 'wind', gain: 0.3 });
  host.send(event('panel.input', { id: 'add' }));
  host.send(event('sounds.changed'));
  await tick();
  playing = new Set();
  host.send(event('sounds.stopped', { reason: 'player' }));
  await new Promise((r) => setTimeout(r, 700)); // panel.set's own pace
  assert.deepEqual(shown(), [['Wind', false], ['Sea', false]]);
  assert.equal(panels.at(-1).at(-1).text, 'Stopped: you played.');
});
