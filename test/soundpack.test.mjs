// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// API 1.6 `soundPack` (spec/api.md §9.12): the manifest's rules, `rigp sounds`, the catalogue's line, and what the SDK
// hands the plugin. The recordings are made here: this repository holds no audio.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalogueAdd, catalogueErrors, checkManifest, checkSounds, main, pack, packSounds, rawPublicKey, readSoundPack,
  readZip, sign, zipStored } from '../tools/rigp.mjs';
import { compile } from '../tools/schema-lite.mjs';
import { createPlugin } from '../sdk/js/rig-plugin.js';
import { wav } from '../examples/hello-sounds/make-sounds.mjs';
import { FakeHost } from './lib/fake-host.mjs';
import { MANIFESTS } from './lib/fixtures.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const schema = compile(JSON.parse(readFileSync(join(ROOT, 'spec/manifest.schema.json'), 'utf8')));
const M = MANIFESTS.packIntegration;
const only = (s) => ({ ...M, soundPack: { ...M.soundPack, ...s } });
const URL_OK = 'https://github.com/example/moods/releases/download/v1/Test-sounds-1.0.0.zip';
const TONE = wav(0.01, () => 0);
const LIST = JSON.stringify({ instruments: [{ id: 'test-a', name: 'A', ext: 'wav', layers: [{ dir: 'a', notes: ['C4'] }] }] });

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'rigp-pack-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function folder(at, files) {
  for (const [f, d] of Object.entries(files)) {
    mkdirSync(dirname(join(at, f)), { recursive: true });
    writeFileSync(join(at, f), d);
  }
  return at;
}

test('rigp: soundPack in a manifest', () => {
  assert.deepEqual(checkManifest(M), { errors: [], warnings: checkManifest(M).warnings });
  const local = only({ url: undefined, sha256: undefined, size: undefined });
  assert.deepEqual(checkManifest(local).errors, []);
  assert.match(checkManifest(local).warnings.join('\n'), /only from the folder beside the plugin's own/);
  for (const [m, want] of [
    [{ ...M, api: '1.5' }, /\/soundPack: needs "api": "1\.6"/],
    [only({ url: 'https://example.com/a.zip' }), /\/soundPack\/url: must be a release asset/],
    [only({ url: 'https://github.com/a/b/raw/main/x.zip' }), /\/soundPack\/url: must be a release asset/],
    [only({ earlier: [M.soundPack.files] }), /earlier: has this version's own digest/],
  ]) assert.match(checkManifest(m).errors.join('\n'), want);
  // an importer or a content pack can't, and half an address is none
  const half = { ...M, soundPack: { ...M.soundPack } };
  delete half.soundPack.size;
  assert.equal(schema(JSON.parse(JSON.stringify(M))).valid, true);
  assert.equal(schema(half).valid, false);
  assert.equal(schema({ ...MANIFESTS.panelImporter, soundPack: M.soundPack }).valid, false);
});

test('rigp sounds pack: one folder in the zip, the block, and what an update would cost', (t) => {
  const dir = temp(t);
  const sounds = folder(join(dir, 'Test sounds'), { 'manifest.json': LIST, 'a/C4.wav': TONE, 'about.json': '{"v":1}', '.DS_Store': 'x' });
  const out = join(dir, 'one.zip');
  const r = packSounds(sounds, { version: '1.0.0', out, url: URL_OK });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(readZip(readFileSync(out)).map((e) => e.name), ['Test sounds/a/C4.wav', 'Test sounds/about.json', 'Test sounds/manifest.json']);
  assert.deepEqual(checkManifest({ ...M, soundPack: r.soundPack }).errors, []);
  assert.equal(schema({ ...M, soundPack: r.soundPack }).valid, true);
  // the digest is the folder's, however it came: a zip or a folder, with Finder's files or without
  assert.equal(readSoundPack(out).digest, r.soundPack.files);
  assert.equal(r.soundPack.files, readSoundPack(sounds).digest);
  // the known value: Rig computes the same (native/apple/tests/plugins/pack.swift)
  assert.equal(readSoundPack(folder(join(dir, 'k', 'Known'), { 'a.txt': 'a', 'b/c.md': 'c', 'manifest.json': '{"instruments":[1]}' })).digest,
    '5449edfa9c3501e431187780f883a2f7e09dabbadefd606254baf3cced8f2e5c');
  // the next one: only text differs, and it says so
  writeFileSync(join(sounds, 'about.json'), '{"v":2}');
  const next = packSounds(sounds, { version: '1.0.1', out: join(dir, 'two.zip'), earlier: [out, r.soundPack.files] });
  assert.deepEqual(next.soundPack.earlier, [r.soundPack.files]);
  assert.match(next.notes.join('\n'), /only about\.json differs\. Everybody would download the sounds again/);
  assert.match(packSounds(sounds, { version: '1.0.2', out: join(dir, 'three.zip'), earlier: [join(dir, 'two.zip')] }).notes.join(), /the same files/);
});

test('rigp sounds: what Rig would refuse', (t) => {
  const dir = temp(t);
  let n = 0;
  const why = (files, name = 'Test sounds') => {
    n += 1;
    const d = folder(join(dir, String(n), name), { 'manifest.json': LIST, 'a/C4.wav': TONE, ...files });
    return packSounds(d, { version: '1.0.0', out: join(dir, 'x.zip') }).errors.join('\n');
  };
  assert.equal(why({}), '');
  assert.match(why({ 'a/run.sh': '#!/bin/sh' }), /a\/run\.sh: only recordings/);
  assert.match(why({ 'a/D4.wav': 'not one' }), /a\/D4\.wav: not a wav recording/);
  assert.match(why({ 'songs/a.json': '{}' }), /songs\/a\.json: that makes it a patch pack/);
  assert.match(why({ 'pack.json': '{}' }), /pack\.json: that makes it a patch pack/);
  assert.match(why({ 'manifest.json': '{}' }), /must list its "instruments"/);
  assert.match(why({}, 'x!'), /the folder's name/);
  const d = folder(join(dir, 'v', 'Test sounds'), { 'manifest.json': LIST, 'a/C4.wav': TONE });
  assert.match(packSounds(d, { version: '1', out: join(dir, 'x.zip') }).errors.join(), /--version/);
  assert.match(packSounds(d, { version: '1.0.0', out: join(dir, 'x.zip'), url: 'https://example.com/x.zip' }).errors.join(), /--url must be a release asset/);
  writeFileSync(join(dir, 'two.zip'), zipStored([{ name: 'a/x.txt', data: TONE }, { name: 'b/x.txt', data: TONE }]));
  assert.match(readSoundPack(join(dir, 'two.zip')).errors.join(), /one folder at the top/);
});

test('rigp sounds check, and the catalogue says what comes along', (t) => {
  const dir = temp(t);
  const sounds = folder(join(dir, 'Test sounds'), { 'manifest.json': LIST, 'a/C4.wav': TONE });
  const zip = join(dir, 'Test-sounds-1.0.0.zip');
  const { soundPack } = packSounds(sounds, { version: '1.0.0', out: zip, url: URL_OK });
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const keys = { 'test-a': rawPublicKey(publicKey) };
  const opts = { key: privateKey, keyId: 'test-a', keys };
  const make = (version, p) => {
    const d = folder(join(dir, version), { 'main.js': '', 'manifest.json': JSON.stringify({ ...M, version, soundPack: p }) });
    assert.deepEqual(sign(d, opts).errors, []);
    const out = join(dir, `${M.id}-${version}.zip`);
    assert.deepEqual(pack(d, out, { keys }).errors, []);
    return { d, add: () => catalogueAdd(join(dir, 'index.json'), { ...opts, zip: out, url: `https://github.com/a/b/releases/download/v/${M.id}-${version}.zip` }) };
  };
  const one = make('1.0.0', soundPack);
  const said = [];
  const io = { log: (x) => said.push(x), error: (x) => said.push(x) };
  assert.equal(main(['sounds', 'check', one.d, zip, '--trust', `test-a=${keys['test-a']}`], io), 0, said.join('\n'));
  assert.equal(checkSounds(folder(join(dir, 'plain'), { 'main.js': '', 'manifest.json': JSON.stringify({ ...M, soundPack }) }), sounds).ok, true);
  writeFileSync(join(sounds, 'a/C4.wav'), wav(0.02, () => 0));
  assert.match(checkSounds(join(dir, 'plain'), sounds).errors.join('\n'), /\/soundPack\/files: these files are/);
  const r = one.add();
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.catalogue.plugins[0].soundPack, { name: 'Test sounds', version: '1.0.0', size: soundPack.size });
  const { url, sha256, size, ...local } = soundPack;
  assert.match(make('1.1.0', local).add().errors.join(), /soundPack has no url/);
  const bad = structuredClone(r.catalogue);
  bad.plugins[0].soundPack.size = 0;
  assert.match(catalogueErrors(bad, { keys }).join('\n'), /soundPack: must be \{name, version, size\}/);
});

test('SDK: welcome.soundPack and the two events', async () => {
  const host = new FakeHost({ methods: { 'soundPack.get': () => ({ state: 'getting' }) }, autoWelcome: { api: '1.6', rig: '2.8.0', soundPack: { state: 'getting', version: '1.1.0' } } });
  const rig = createPlugin({ id: M.id, version: M.version, api: '1.6', channel: host.channel });
  const heard = [];
  rig.on('soundPack.changed', (d) => heard.push(['soundPack.changed', d.state]));
  rig.on('instruments.changed', () => heard.push(['instruments.changed']));
  await rig.start();
  assert.deepEqual(rig.welcome.soundPack, { state: 'getting', version: '1.1.0' });
  host.send({ v: 1, t: 'event', name: 'soundPack.changed', data: { state: 'ready', version: '1.1.0' } });
  host.send({ v: 1, t: 'event', name: 'instruments.changed', data: {} });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(heard, [['soundPack.changed', 'ready'], ['instruments.changed']]);
  assert.equal(rig.soundPack.state, 'getting', 'as the welcome said');
  assert.deepEqual(await rig.soundPack.get(), { state: 'getting' });
  assert.deepEqual(host.invalid, []);
});

test('rigp runs through a link to its folder', (t) => {
  const dir = temp(t);
  symlinkSync(ROOT, join(dir, 'sdk'));
  const r = spawnSync(process.execPath, [join(dir, 'sdk/tools/rigp.mjs'), 'sounds'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /rigp sounds pack/);
});
