// The hello-importer example, run end to end against the fake host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPlugin, RigError } from '../examples/hello-importer/rig-plugin.js';
import { setup, parseNote, slugify } from '../examples/hello-importer/main.js';
import { FakeHost, tick } from './lib/fake-host.mjs';

test('the example ships an exact copy of the SDK', () => {
  const a = readFileSync(new URL('../sdk/js/rig-plugin.js', import.meta.url), 'utf8');
  const b = readFileSync(new URL('../examples/hello-importer/rig-plugin.js', import.meta.url), 'utf8');
  assert.equal(a, b);
});

test('note names and slugs', () => {
  assert.deepEqual(parseNote('C3.wav'), { note: 'C3', midi: 48 });
  assert.deepEqual(parseNote('f#4.WAV'), { note: 'Gb4', midi: 66 });
  assert.deepEqual(parseNote('Bb-1.wav'), { note: 'Bb-1', midi: 10 });
  assert.equal(parseNote('E#3.wav'), null);
  assert.equal(parseNote('notes.txt'), null);
  assert.equal(slugify('My Piano!'), 'my-piano');
  assert.equal(slugify('***'), 'instrument');
});

function fakeLibrary() {
  const committed = [];
  const converted = [];
  const aborted = [];
  const tree = {
    h1: { name: 'Felt Piano', kind: 'folder', entries: [
      { h: 'f1', name: 'C3.wav', kind: 'file', bytes: 1000 },
      { h: 'f2', name: 'A2.wav', kind: 'file', bytes: 2000 },
      { h: 'f3', name: 'readme.txt', kind: 'file', bytes: 10 },
    ] },
    h2: { name: 'Empty', kind: 'folder', entries: [{ h: 'f4', name: 'x.txt', kind: 'file', bytes: 1 }] },
    h3: { name: 'Broken Pad', kind: 'folder', entries: [{ h: 'f5', name: 'D3.wav', kind: 'file', bytes: 5 }] },
  };
  const methods = {
    'fs.stat': ({ h }) => ({ name: tree[h].name, kind: tree[h].kind, bytes: 0 }),
    // two entries a page, to exercise paging (spec §9.3)
    'fs.list': ({ h, cursor }) => {
      const start = cursor ? Number(cursor) : 0;
      const entries = tree[h].entries.slice(start, start + 2);
      return start + 2 < tree[h].entries.length ? { entries, next: String(start + 2) } : { entries };
    },
    'out.begin': () => null,
    'convert': (args) => {
      if (args.src === 'f5') throw new RigError('failed', 'not audio');
      converted.push(args);
      return { bytes: 10 };
    },
    'out.commit': ({ manifest }) => { committed.push(manifest); return { installed: manifest.instruments[0].id,
      rescanned: false }; },
    'out.abort': ({ out }) => { aborted.push(out); return null; },
  };
  return { methods, committed, converted, aborted };
}

test('scan finds folders of note-named WAVs; import converts and commits a manifest', async () => {
  const lib = fakeLibrary();
  const host = new FakeHost({ methods: lib.methods, autoWelcome: { settings: { release: 0.5 } } });
  const rig = setup(createPlugin({ id: 'com.example.hello-importer', version: '1.0.0', channel: host.channel }));
  await rig.start();

  const scan = await host.call('importer.scan', { roots: ['h1', 'h2', 'h3'] });
  assert.equal(scan.ok, true);
  assert.deepEqual(scan.value.items, [
    { key: 'h1', name: 'Felt Piano', out: 'samples', bytes: 3000 },
    { key: 'h3', name: 'Broken Pad', out: 'samples', bytes: 5 },
  ]);

  const imp = await host.call('importer.import', { keys: ['h1', 'h3'], out: 'o1' });
  assert.deepEqual(imp.value, { imported: 1, failed: 1 });
  assert.deepEqual(lib.converted.map((c) => [c.src, c.dst, c.format]), [
    ['f2', 'o1:samples/A2.m4a', 'aac'],
    ['f1', 'o1:samples/C3.m4a', 'aac'],
  ]);
  const inst = lib.committed[0].instruments[0];
  assert.equal(inst.id, 'felt-piano');
  assert.deepEqual(inst.layers, [{ vel: [0, 127], dir: 'samples', notes: ['A2', 'C3'] }]);
  assert.equal(inst.release, 0.5);
  assert.deepEqual(lib.aborted, ['o1']);
  await tick(150);
  const progress = host.sent.filter((m) => m.t === 'progress');
  assert.equal(progress.at(-1).state, 'done');
  // each report carries only the item that changed; the latest state per key is the item's outcome
  const latest = {};
  for (const p of progress) for (const i of p.items || []) latest[i.key] = i.state;
  assert.deepEqual(latest, { h1: 'done', h3: 'failed' });
  assert.ok(progress.every((p) => (p.items || []).length <= 2)); // merged reports: one entry per key at most
  assert.deepEqual(host.invalid, []);
});

test('import can be cancelled', async () => {
  const lib = fakeLibrary();
  let release;
  lib.methods.convert = () => new Promise((r) => { release = r; });
  const host = new FakeHost({ methods: lib.methods, autoWelcome: {} });
  const rig = setup(createPlugin({ id: 'com.example.hello-importer', version: '1.0.0', channel: host.channel }));
  await rig.start();
  await host.call('importer.scan', { roots: ['h1'] });
  const imp = host.call('importer.import', { keys: ['h1'], out: 'o1' });
  await tick(20);
  await host.call('importer.cancel', {});
  release({ bytes: 1 });
  const r = await imp;
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'cancelled');
  assert.deepEqual(lib.committed, []);
  assert.deepEqual(lib.aborted, ['o1']);
});

test('scan results come a page at a time; names are cleaned for display', async () => {
  const lib = fakeLibrary();
  const host = new FakeHost({ methods: lib.methods, autoWelcome: {} });
  const rig = setup(createPlugin({ id: 'com.example.hello-importer', version: '1.0.0', channel: host.channel }));
  await rig.start();
  const first = await host.call('importer.scan', { roots: ['h1', 'h3'], limit: 1 });
  assert.deepEqual(first.value, { items: [{ key: 'h1', name: 'Felt Piano', out: 'samples', bytes: 3000 }], next: '1' });
  const second = await host.call('importer.scan', { roots: ['h1', 'h3'], cursor: '1', limit: 1 });
  assert.deepEqual(second.value, { items: [{ key: 'h3', name: 'Broken Pad', out: 'samples', bytes: 5 }] });

  lib.methods['fs.stat'] = () => ({ name: 'Evil\u202eName\nhere', kind: 'folder', bytes: 0 });
  const third = await host.call('importer.scan', { roots: ['h1'] });
  assert.equal(third.value.items[0].name, 'Evil Name here');
  assert.deepEqual(host.invalid, []);
});
