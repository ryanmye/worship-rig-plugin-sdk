// API 1.2 `window` (spec/api.md §9.8): the rigp rules, the schemas, the SDK's helper against the fake host, rig-window.js
// for the window's page, and the hello-window example.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '../tools/schema-lite.mjs';
import { validate, checkManifest, summarizePermissions } from '../tools/rigp.mjs';
import { createPlugin, WINDOW_LIMITS } from '../sdk/js/rig-plugin.js';
import { setup, panelItems } from '../examples/hello-window/main.js';
import { FakeHost, tick } from './lib/fake-host.mjs';
import { MANIFESTS } from './lib/fixtures.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const EXAMPLE = join(ROOT, 'examples/hello-window');
const schema = compile(JSON.parse(readFileSync(join(ROOT, 'spec/manifest.schema.json'), 'utf8')));
const made = [];
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

const W = MANIFESTS.windowIntegration;
const without = (o, k) => {
  const { [k]: _gone, ...rest } = o;
  return rest;
};
const withWindow = (over) => ({ ...W, window: { ...W.window, ...over } });

test('rigp: a window on an integration, API 1.2 and Rig 2.3, is fine; its rules in their exact words', () => {
  assert.deepEqual(checkManifest(W).errors, []);
  const cases = [
    [{ ...W, api: '1.1' }, '/permissions/window: needs "api": "1.2"'],
    [{ ...W, permissions: {} }, '/window: needs "permissions": { "window": true }'],
    [without(W, 'window'), '/permissions/window: needs a "window" block'],
    [{ ...W, minRig: '2.2.0' }, '/minRig: window needs Worship Rig 2.3.0 or later'],
  ];
  for (const [m, words] of cases) assert.ok(checkManifest(m).errors.includes(words), words);
  // out of Rig's range: clamped there, a warning here
  const odd = checkManifest(withWindow({ width: 5000, minHeight: 10 }));
  assert.deepEqual(odd.errors, []);
  assert.match(odd.warnings.join('\n'), /window\/width: 5000 is outside 320 to 1600; Rig clamps it/);
  assert.match(odd.warnings.join('\n'), /window\/minHeight: 10 is outside/);
  assert.match(checkManifest(withWindow({ minWidth: 800 })).warnings.join('\n'), /least size is above its size/);
  assert.ok(summarizePermissions(W).includes('Opens its own window'));
});

test('schema: what a window block may hold', () => {
  assert.equal(schema(W).valid, true);
  for (const bad of [{ entry: 'ui.js' }, { entry: '../x.html' }, { entry: '/x.html' }, { title: '' },
    { title: 'x'.repeat(25) }, { width: 0 }, { height: '400' }, { level: 'floating' }, { entry: undefined },
    { width: undefined }]) {
    const m = JSON.parse(JSON.stringify(withWindow(bad)));
    assert.equal(schema(m).valid, false, JSON.stringify(bad));
  }
  assert.equal(schema({ ...W, permissions: { window: false } }).valid, false);
  assert.equal(schema({ ...MANIFESTS.importer, window: W.window }).valid, false, 'not an importer\'s');
  assert.equal(schema({ ...MANIFESTS.content, window: W.window }).valid, false, 'not a content pack\'s');
});

test('rigp validate: the page is in the folder; inline script and style are warned about', () => {
  const ok = validate(EXAMPLE);
  assert.deepEqual(ok.errors, []);
  assert.doesNotMatch(ok.warnings.join('\n'), /window\.html/);
  const dir = mkdtempSync(join(tmpdir(), 'rigp-window-'));
  made.push(dir);
  cpSync(EXAMPLE, dir, { recursive: true });
  writeFileSync(join(dir, 'window.html'), '<style>b{}</style><!-- <script>no()</script> --><b style="x:y" '
    + 'onclick="go()">x</b><script>go()</script><script type="module" src="window.js"></script>');
  const w = validate(dir).warnings.filter((x) => x.startsWith('window.html'));
  assert.equal(w.length, 4, w.join('\n'));
  rmSync(join(dir, 'window.html'));
  assert.ok(validate(dir).errors.includes('/window/entry: window.html is not a file here'));
});

const event = (name, data = {}) => ({ t: 'event', name, data });
async function started(methods) {
  const host = new FakeHost({ methods, autoWelcome: { api: '1.2', rig: '2.3.0' } });
  const rig = createPlugin({ id: 'org.example.lights', version: '0.1.0', api: '1.2', channel: host.channel });
  await rig.start();
  return { host, rig };
}

test('SDK: rig.window opens, sends, listens; nothing goes out without an open window', async () => {
  const got = [];
  const { host, rig } = await started({ 'window.open': () => null, 'window.close': () => null,
    'window.send': (a) => { got.push(a.data); return null; } });
  const seen = [];
  rig.window.onOpened(() => seen.push('opened'));
  rig.window.onClosed((why) => seen.push(why));
  rig.window.onMessage((d) => seen.push(d));
  await assert.rejects(rig.window.send(1), { code: 'failed' });
  assert.equal(await rig.window.open(), null);
  assert.equal(rig.window.isOpen, false, 'not before window.opened');
  host.send(event('window.opened'));
  await tick(5);
  assert.equal(rig.window.isOpen, true);
  await rig.window.send({ scene: 'sea' });
  await rig.window.send(null);
  await assert.rejects(rig.window.send(undefined), { code: 'invalid' });
  await assert.rejects(rig.window.send(() => {}), { code: 'invalid' });
  host.send(event('window.message', { data: [1, 2] }));
  host.send(event('window.closed', { reason: 'user' }));
  await tick(5);
  assert.deepEqual(got, [{ scene: 'sea' }, null]);
  assert.deepEqual(seen, ['opened', [1, 2], 'user']);
  await assert.rejects(rig.window.send(1), { code: 'failed' });
  assert.deepEqual(host.invalid, []);
});

test('SDK: a refused open keeps its code; sends past the pace are refused at once, not queued', async () => {
  let n = 0;
  const { host, rig } = await started({
    'window.open': () => { throw Object.assign(new Error('the user did not ask'), { code: 'refused' }); },
    'window.send': () => { n += 1; return null; } });
  await assert.rejects(rig.window.open(), { code: 'refused' });
  host.send(event('window.opened'));
  await tick(5);
  const all = await Promise.allSettled(Array.from({ length: 200 }, (_, i) => rig.window.send(i)));
  const over = all.filter((r) => r.status === 'rejected');
  assert.ok(over.length >= 200 - WINDOW_LIMITS.sdkSendBurst - 20 && over.every((r) => r.reason.code === 'rate-limited'));
  assert.equal(n, 200 - over.length);
});

test('rig-window.js: wraps the page\'s bridge; without one, preview() plays the main page', async () => {
  const file = new URL('../sdk/js/rig-window.js', import.meta.url).href;
  const plain = await import(`${file}?plain`);
  const got = [];
  const off = plain.onMessage((d) => got.push(d));
  assert.deepEqual([plain.inRig, plain.send(1)], [false, false]);
  plain.preview('a');
  off();
  plain.preview('b');
  assert.deepEqual(got, ['a']);
  const calls = [];
  globalThis.rigWindow = { send: (d) => { calls.push(d); return true; }, onMessage: (fn) => { calls.push(fn); return off; } };
  try {
    const inRig = await import(`${file}?rig`);
    assert.deepEqual([inRig.inRig, inRig.send({ a: 1 })], [true, true]);
    const fn = () => {};
    inRig.onMessage(fn);
    inRig.preview('never');
    assert.deepEqual(calls, [{ a: 1 }, fn]);
  } finally {
    delete globalThis.rigWindow;
  }
});

test('the example: the panel opens the window and both show one state', async () => {
  const sent = [];
  let open = 0;
  const updates = [];
  const { host, rig } = await started({ 'panel.set': () => null, 'panel.update': (a) => { updates.push(a); return null; },
    'window.open': () => { open += 1; return null; }, 'window.send': (a) => { sent.push(a.data); return null; } });
  setup(rig);
  await rig.showPanel();
  assert.deepEqual(rig.panel.items, panelItems({ scene: 'dawn', glow: 60 }, false));
  host.send(event('panel.input', { id: 'show' }));
  await tick(5);
  assert.equal(open, 1);
  host.send(event('window.opened'));
  await tick(5);
  assert.deepEqual(sent, [{ scene: 'dawn', glow: 60 }]);
  host.send(event('window.message', { data: { id: 'scene', value: 'night' } }));
  host.send(event('window.message', { data: { id: 'scene', value: 'nowhere' } }));
  host.send(event('window.message', { data: null }));
  host.send(event('panel.input', { id: 'glow', value: 25 }));
  await tick(5);
  assert.deepEqual(sent.slice(1), [{ scene: 'night', glow: 60 }, { scene: 'night', glow: 25 }]);
  assert.ok(updates.some((u) => u.id === 'scene' && u.props.value === 'night'), 'the panel follows the window');
  assert.deepEqual(host.invalid, []);
});
