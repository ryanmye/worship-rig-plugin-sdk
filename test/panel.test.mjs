// API 1.1 `panel` (spec/api.md §9.6): the rigp rules, the schemas, the SDK's checks and helper against the fake host,
// and the hello-panel example.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '../tools/schema-lite.mjs';
import { validate, checkManifest, summarizePermissions } from '../tools/rigp.mjs';
import { createPlugin, RigError, PANEL_LIMITS, PANEL_TYPES, validatePanelItems, validatePanelUpdate, METHODS,
  EVENTS, validateSettingsValues } from '../sdk/js/rig-plugin.js';
import { setup, panelItems, statusLine, snapLevel, MOODS } from '../examples/hello-panel/main.js';
import { FakeHost, tick } from './lib/fake-host.mjs';
import { MANIFESTS, PANEL_ITEMS } from './lib/fixtures.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (p) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'));
const manifestSchema = compile(read('spec/manifest.schema.json'));
const messagesSchema = compile(read('spec/messages.schema.json'));
const fromPlugin = compile(read('spec/messages.schema.json'), { entry: '#/$defs/fromPlugin' });

const made = [];
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
/** rigp validate on a lone manifest (schema and rules; file checks skipped). */
function validateManifest(m) {
  const dir = mkdtempSync(join(tmpdir(), 'rigp-panel-'));
  made.push(dir);
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(m));
  return validate(join(dir, 'manifest.json'));
}

// ---------- rigp ----------

const PANEL = MANIFESTS.panelIntegration;
const without = (o, k) => {
  const { [k]: _gone, ...rest } = o;
  return rest;
};

test('rigp: a panel on an integration or an importer, API 1.1 and Rig 2.2, is fine', () => {
  for (const m of [PANEL, MANIFESTS.panelImporter]) {
    const r = validateManifest(m);
    assert.deepEqual(r.errors, [], m.id);
    assert.equal(r.ok, true);
  }
  assert.deepEqual(checkManifest({ ...PANEL, minRig: '2.3.1' }).errors, []);
  assert.deepEqual(checkManifest({ ...PANEL, minRig: '3.0.0' }).errors, []);
});

test('rigp: the panel rules, in their exact words', () => {
  const cases = [
    [{ ...PANEL, api: '1.0' }, '/permissions/panel: needs "api": "1.1"'],
    [{ ...PANEL, permissions: { read: ['song'] } }, '/panel: needs "permissions": { "panel": true }'],
    [without(PANEL, 'panel'), '/permissions/panel: needs a "panel" block'],
    [{ ...PANEL, minRig: '2.1.0' }, '/minRig: panel needs Worship Rig 2.2.0 or later'],
    [{ ...PANEL, minRig: '1.9.9' }, '/minRig: panel needs Worship Rig 2.2.0 or later'],
  ];
  for (const [m, words] of cases) {
    assert.ok(checkManifest(m).errors.includes(words), `${words}: got ${checkManifest(m).errors.join(' | ')}`);
    const r = validateManifest(m);
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => e.includes(words)), words);
  }
  // an old manifest that asks for the permission alone gets every reason at once
  const old = { ...without(PANEL, 'panel'), api: '1.0', minRig: '2.1.0' };
  assert.deepEqual(checkManifest(old).errors, ['/permissions/panel: needs "api": "1.1"',
    '/permissions/panel: needs a "panel" block', '/minRig: panel needs Worship Rig 2.2.0 or later']);
});

test('rigp: API 1.0 to 1.7 are accepted, 1.8 and up are refused; 1.3 needs Rig 2.4, 1.4 Rig 2.5, 1.6 Rig 2.8, 1.7 Rig 2.9', () => {
  const base = MANIFESTS.importer;
  assert.deepEqual(checkManifest({ ...base, api: '1.0' }).errors, []);
  assert.deepEqual(checkManifest({ ...base, api: '1.1' }).errors, []);
  assert.deepEqual(checkManifest({ ...base, api: '1.2' }).errors, []);
  assert.deepEqual(checkManifest({ ...base, api: '1.3', minRig: '2.4.0' }).errors, []);
  assert.deepEqual(checkManifest({ ...base, api: '1.3', minRig: '2.3.0' }).errors,
    ['/minRig: API 1.3 needs Worship Rig 2.4.0 or later (it says 2.3.0)']);
  assert.deepEqual(checkManifest({ ...base, api: '1.4', minRig: '2.5.0' }).errors, []);
  assert.deepEqual(checkManifest({ ...base, api: '1.4', minRig: '2.4.0' }).errors,
    ['/minRig: API 1.4 needs Worship Rig 2.5.0 or later (it says 2.4.0)']);
  assert.deepEqual(checkManifest({ ...base, api: '1.5', minRig: '2.6.0' }).errors, []);
  assert.deepEqual(checkManifest({ ...base, api: '1.5', minRig: '2.5.0' }).errors,
    ['/minRig: API 1.5 needs Worship Rig 2.6.0 or later (it says 2.5.0)']);
  assert.deepEqual(checkManifest({ ...base, api: '1.6', minRig: '2.8.0' }).errors, []);
  assert.deepEqual(checkManifest({ ...base, api: '1.6', minRig: '2.7.0' }).errors,
    ['/minRig: API 1.6 needs Worship Rig 2.8.0 or later (it says 2.7.0)']);
  assert.deepEqual(checkManifest({ ...base, api: '1.7', minRig: '2.8.0' }).errors,
    ['/minRig: API 1.7 needs Worship Rig 2.9.0 or later (it says 2.8.0)']);
  assert.match(checkManifest({ ...base, api: '1.8', minRig: '2.9.0' }).errors.join(), /\/api: needs API 1\.8; this rigp knows 1\.7/);
  assert.match(checkManifest({ ...base, api: '1.10' }).errors.join(), /needs API 1\.10/);
  assert.match(checkManifest({ ...base, api: '2.0' }).errors.join(), /not API 1\.x/);
  // a 1.0 manifest without a panel is untouched by the panel rules
  assert.doesNotMatch(checkManifest(MANIFESTS.integration).errors.join(), /panel/);
});

test('rigp: a content pack may not ask for a panel', () => {
  const pads = MANIFESTS.content;
  for (const m of [{ ...pads, api: '1.1', minRig: '2.2.0', panel: { title: 'Pads' } },
    { ...pads, api: '1.1', minRig: '2.2.0', permissions: { panel: true } },
    { ...pads, api: '1.1', minRig: '2.2.0', permissions: { panel: true }, panel: { title: 'Pads' } }]) {
    assert.equal(manifestSchema(m).valid, false, JSON.stringify(m));
    assert.equal(validateManifest(m).ok, false);
  }
});

test('manifest schema: the panel block and the permission', () => {
  const ok = (over) => manifestSchema({ ...PANEL, ...over }).valid;
  assert.equal(ok({ panel: { title: 'A' } }), true);
  assert.equal(ok({ panel: { title: 'Twelve chars' } }), true);
  assert.equal(ok({ panel: { title: 'Thirteen char' } }), false);
  assert.equal(ok({ panel: { title: '' } }), false);
  assert.equal(ok({ panel: { title: 'Bad\u202etitle' } }), false, 'display text rules apply');
  assert.equal(ok({ panel: {} }), false);
  assert.equal(ok({ panel: { title: 'A', icon: 'x' } }), false, 'only title in the block');
  assert.equal(ok({ panel: 'Ambient' }), false);
  assert.equal(ok({ permissions: { panel: false } }), false, 'only the literal true');
  assert.equal(ok({ permissions: { panel: 'yes' } }), false);
  assert.equal(manifestSchema({ ...MANIFESTS.panelImporter, permissions: { write: ['samples'], panel: 1 } }).valid,
    false);
});

test('rigp: the catalogue summary line', () => {
  assert.ok(summarizePermissions(PANEL).includes('Adds a tab to Perform\'s sidebar'));
  assert.ok(!summarizePermissions(MANIFESTS.integration).includes('Adds a tab to Perform\'s sidebar'));
});

// ---------- messages schema ----------

const setCall = (items) => ({ v: 1, t: 'call', id: 1, method: 'panel.set', args: { items } });
const updCall = (id, props) => ({ v: 1, t: 'call', id: 2, method: 'panel.update', args: { id, props } });

test('messages schema: panel.set items', () => {
  assert.equal(fromPlugin(setCall(PANEL_ITEMS)).valid, true);
  assert.equal(fromPlugin(setCall([])).valid, true, 'an empty panel');
  const bad = [
    [{ type: 'heading', text: 'x', tone: 'muted' }, 'a field outside the type'],
    [{ type: 'image', id: 'i' }, 'an unknown type'],
    [{ text: 'x' }, 'no type'],
    [{ type: 'heading' }, 'no text'],
    [{ type: 'heading', text: '' }, 'empty text'],
    [{ type: 'button', label: 'Go' }, 'a button without an id'],
    [{ type: 'button', id: 'Go', label: 'Go' }, 'an id with capitals'],
    [{ type: 'button', id: 'x'.repeat(33), label: 'Go' }, 'an id of 33'],
    [{ type: 'button', id: 'go', label: 'Go', style: 'loud' }, 'an unknown style'],
    [{ type: 'toggle', id: 't', label: 'T', value: 'yes' }, 'a toggle value that is not a boolean'],
    [{ type: 'toggle', id: 't', label: 'T' }, 'a toggle without a value'],
    [{ type: 'choice', id: 'c', options: [{ value: 'a', label: 'A' }], value: 'a' }, 'one option'],
    [{ type: 'choice', id: 'c', options: Array.from({ length: 49 }, (_, i) => ({ value: i, label: `${i}` })),
      value: 0 }, '49 options'],
    [{ type: 'choice', id: 'c', options: [{ value: '', label: 'A' }, { value: 'b', label: 'B' }], value: null },
      'an empty option value'],
    [{ type: 'choice', id: 'c', options: [{ value: true, label: 'A' }, { value: 'b', label: 'B' }], value: null },
      'a boolean option value'],
    [{ type: 'choice', id: 'c', options: [{ value: 'a', label: 'A', x: 1 }, { value: 'b', label: 'B' }],
      value: null }, 'an option with an extra field'],
    [{ type: 'slider', id: 's', label: 'S', min: 0, max: 1, value: 0, step: 0 }, 'a step of 0'],
    [{ type: 'slider', id: 's', label: 'S', min: 0, value: 0 }, 'a slider without max'],
    [{ type: 'row', items: [] }, 'an empty row'],
    [{ type: 'row', items: Array.from({ length: 5 }, (_, i) => ({ type: 'button', id: `b${i}`, label: 'B' })) },
      'a row of 5'],
    [{ type: 'row', items: [{ type: 'heading', text: 'x' }] }, 'a heading in a row'],
    [{ type: 'row', items: [{ type: 'row', items: [{ type: 'button', id: 'b', label: 'B' }] }] }, 'a row in a row'],
  ];
  for (const [item, why] of bad) assert.equal(fromPlugin(setCall([item])).valid, false, why);
  assert.equal(fromPlugin({ v: 1, t: 'call', id: 1, method: 'panel.set', args: {} }).valid, false, 'no items');
});

test('messages schema: panel.update and the panel events', () => {
  assert.equal(fromPlugin(updCall('level', { value: 50, valueText: '50 %' })).valid, true);
  assert.equal(fromPlugin(updCall('on', { value: false, disabled: true })).valid, true);
  assert.equal(fromPlugin(updCall('mood', { value: null })).valid, true);
  assert.equal(fromPlugin(updCall('mood', {})).valid, true);
  for (const k of ['type', 'id', 'items']) assert.equal(fromPlugin(updCall('x', { [k]: 'button' })).valid, false, k);
  assert.equal(fromPlugin(updCall('x', { colour: 'red' })).valid, false, 'an unknown prop');
  assert.equal(fromPlugin(updCall('X', { value: 1 })).valid, false, 'a bad id');
  assert.equal(fromPlugin({ v: 1, t: 'call', id: 1, method: 'panel.update', args: { id: 'x' } }).valid, false);
  const ev = (name, data) => messagesSchema({ v: 1, t: 'event', name, data }).valid;
  assert.equal(ev('panel.input', { id: 'go' }), true);
  assert.equal(ev('panel.input', { id: 'on', value: true }), true);
  assert.equal(ev('panel.input', { id: 'level', value: 42.5 }), true);
  assert.equal(ev('panel.input', { value: 1 }), false);
  assert.equal(ev('panel.shown', { shown: false }), true);
  assert.equal(ev('panel.shown', { shown: 'no' }), false);
  assert.equal(messagesSchema({ v: 1, t: 'event', name: 'panel.shown' }).valid, false);
  // the methods go plugin → host only
  const fromHost = compile(read('spec/messages.schema.json'), { entry: '#/$defs/fromHost' });
  assert.equal(fromHost(setCall(PANEL_ITEMS)).valid, false);
  assert.equal(METHODS['panel.set'], 'plugin');
  assert.equal(METHODS['panel.update'], 'plugin');
  assert.ok(EVENTS.includes('panel.input') && EVENTS.includes('panel.shown'));
});

// ---------- validatePanelItems / validatePanelUpdate ----------

const btn = (id, extra = {}) => ({ type: 'button', id, label: 'B', ...extra });

test('validatePanelItems: what passes', () => {
  assert.equal(validatePanelItems(PANEL_ITEMS), null);
  assert.equal(validatePanelItems([]), null);
  assert.deepEqual(PANEL_TYPES, ['heading', 'text', 'button', 'toggle', 'choice', 'slider', 'row', 'status',
    'surround']);
  const ok = [
    { type: 'text', text: 'x', tone: 'warn' },
    { type: 'choice', id: 'c', options: [{ value: 1, label: 'One' }, { value: '1', label: 'Also one' }], value: '1' },
    { type: 'choice', id: 'c2', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], value: null },
    { type: 'choice', id: 'c3', options: [{ value: 'x'.repeat(64), label: 'A' }, { value: -2.5, label: 'B' }],
      value: -2.5 },
    { type: 'slider', id: 's', label: 'S', min: -1, max: 1, value: 7 }, // clamped by Rig, not refused
    { type: 'button', id: 'long', label: 'L'.repeat(500) }, // cut by Rig, not refused
    { type: 'row', items: [btn('r1'), btn('r2'), btn('r3'), { type: 'toggle', id: 'r4', label: 'T', value: true }] },
    { type: 'status', text: 'x', id: undefined }, // undefined fields are left out, as in JSON
  ];
  assert.equal(validatePanelItems(ok), null, JSON.stringify(validatePanelItems(ok)));
  // 48 items with the ones in rows: fine
  const rows = Array.from({ length: 12 }, (_, i) => ({ type: 'row',
    items: [btn(`a${i}`), btn(`b${i}`), btn(`c${i}`)] }));
  assert.equal(validatePanelItems(rows), null);
});

test('validatePanelItems: what fails, and why', () => {
  const cases = [
    ['not a list', { type: 'heading', text: 'x' }, 'invalid', /items: a list/],
    ['not an object', ['x'], 'invalid', /items\[0\]\.an item is an object/],
    ['no type', [{ text: 'x' }], 'invalid', /items\[0\]\.type: unknown type null/],
    ['an unknown type', [{ type: 'image' }], 'invalid', /unknown type "image"/],
    ['an inherited name as type', [{ type: 'constructor' }], 'invalid', /unknown type/],
    ['a field outside the type', [{ type: 'heading', text: 'x', label: 'y' }], 'invalid',
      /a heading has no field label/],
    ['no text', [{ type: 'status' }], 'invalid', /a status needs text/],
    ['text empty after cleaning', [{ type: 'heading', text: '\u0000\u202e ' }], 'invalid', /text: is required text/],
    ['a label that is not a string', [btn('b', { label: 3 })], 'invalid', /label: is a required label/],
    ['a button without an id', [{ type: 'button', label: 'Go' }], 'invalid', /a button needs id/],
    ['a bad id', [btn('Go')], 'invalid', /id: is 1–32 of a-z/],
    ['an id of 33', [btn('x'.repeat(33))], 'invalid', /id:/],
    ['a heading with a bad id', [{ type: 'heading', id: 'a b', text: 'x' }], 'invalid', /id:/],
    ['an unknown tone', [{ type: 'text', text: 'x', tone: 'loud' }], 'invalid', /tone:/],
    ['an unknown style', [btn('b', { style: 'big' })], 'invalid', /style:/],
    ['pressed not a boolean', [btn('b', { pressed: 1 })], 'invalid', /pressed: is true or false/],
    ['disabled null', [btn('b', { disabled: null })], 'invalid', /disabled:/],
    ['a toggle without a value', [{ type: 'toggle', id: 't', label: 'T' }], 'invalid', /a toggle needs value/],
    ['one option', [{ type: 'choice', id: 'c', options: [{ value: 'a', label: 'A' }], value: 'a' }], 'invalid',
      /options: is a list of 2–48/],
    ['49 options', [{ type: 'choice', id: 'c', value: 0,
      options: Array.from({ length: 49 }, (_, i) => ({ value: i, label: 'x' })) }], 'invalid', /2–48/],
    ['an option value twice', [{ type: 'choice', id: 'c', value: 'a',
      options: [{ value: 'a', label: 'A' }, { value: 'a', label: 'B' }] }], 'invalid', /has a value twice/],
    ['an option value of 65', [{ type: 'choice', id: 'c', value: null,
      options: [{ value: 'x'.repeat(65), label: 'A' }, { value: 'b', label: 'B' }] }], 'invalid', /\[0\]\.value/],
    ['an option value that is a boolean', [{ type: 'choice', id: 'c', value: null,
      options: [{ value: false, label: 'A' }, { value: 'b', label: 'B' }] }], 'invalid', /\[0\]\.value/],
    ['an option value NaN', [{ type: 'choice', id: 'c', value: null,
      options: [{ value: NaN, label: 'A' }, { value: 'b', label: 'B' }] }], 'invalid', /\[0\]\.value/],
    ['an option without a label', [{ type: 'choice', id: 'c', value: null,
      options: [{ value: 'a', label: '' }, { value: 'b', label: 'B' }] }], 'invalid', /\[0\]\.label/],
    ['an option with an extra field', [{ type: 'choice', id: 'c', value: null,
      options: [{ value: 'a', label: 'A', hint: 'x' }, { value: 'b', label: 'B' }] }], 'invalid', /no field hint/],
    ['a value that is not an option', [{ type: 'choice', id: 'c', value: 'z',
      options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }], 'invalid', /value: is one of the options/],
    ['a value "1" for option 1', [{ type: 'choice', id: 'c', value: '1',
      options: [{ value: 1, label: 'A' }, { value: 2, label: 'B' }] }], 'invalid', /value:/],
    ['a choice without a value', [{ type: 'choice', id: 'c',
      options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }], 'invalid', /a choice needs value/],
    ['min equal to max', [{ type: 'slider', id: 's', label: 'S', min: 1, max: 1, value: 1 }], 'invalid',
      /min: must be below max/],
    ['an infinite max', [{ type: 'slider', id: 's', label: 'S', min: 0, max: Infinity, value: 1 }], 'invalid',
      /max: is a finite number/],
    ['a step of 0', [{ type: 'slider', id: 's', label: 'S', min: 0, max: 1, value: 0, step: 0 }], 'invalid',
      /step: is a number above 0/],
    ['valueText not a string', [{ type: 'slider', id: 's', label: 'S', min: 0, max: 1, value: 0, valueText: 5 }],
      'invalid', /valueText: is a string/],
    ['an empty row', [{ type: 'row', items: [] }], 'invalid', /a row holds 1–4/],
    ['a row of 5', [{ type: 'row', items: [btn('a'), btn('b'), btn('c'), btn('d'), btn('e')] }], 'invalid',
      /a row holds 1–4/],
    ['a heading in a row', [{ type: 'row', items: [{ type: 'heading', text: 'x' }] }], 'invalid',
      /items\[0\]\.items\[0\]\.type: a row holds only buttons and toggles/],
    ['a row in a row', [{ type: 'row', items: [{ type: 'row', items: [btn('a')] }] }], 'invalid', /only buttons/],
    ['a bad button in a row', [{ type: 'row', items: [btn('a'), btn('b', { label: '' })] }], 'invalid',
      /items\[0\]\.items\[1\]\.label/],
    ['an id twice', [btn('a'), btn('a')], 'invalid', /items\[1\]\.id: "a" is used twice/],
    ['an id twice across a row', [{ type: 'status', id: 'a', text: 'x' }, { type: 'row', items: [btn('a')] }],
      'invalid', /items\[1\]\.items\[0\]\.id: "a" is used twice/],
    ['49 items', Array.from({ length: 49 }, (_, i) => btn(`b${i}`)), 'too-large', /at most 48 items/],
    ['48 counted with rows', [btn('x'), ...Array.from({ length: 12 }, (_, i) => ({ type: 'row',
      items: [btn(`a${i}`), btn(`b${i}`), btn(`c${i}`)] }))], 'too-large', /this has 49/],
  ];
  for (const [name, items, code, re] of cases) {
    const r = validatePanelItems(items);
    assert.ok(r, `${name}: should fail`);
    assert.equal(r.code, code, name);
    assert.match(r.message, re, `${name}: ${r.message}`);
  }
  assert.equal(PANEL_LIMITS.items, 48);
});

test('validatePanelUpdate: against the panel as set', () => {
  const items = PANEL_ITEMS;
  assert.equal(validatePanelUpdate(items, 'level', { value: 55, valueText: '55 %' }), null);
  assert.equal(validatePanelUpdate(items, 'level', { value: 500 }), null, 'clamped by Rig');
  assert.equal(validatePanelUpdate(items, 'on', { value: false, label: 'Shine' }), null);
  assert.equal(validatePanelUpdate(items, 'mood', { value: 2 }), null);
  assert.equal(validatePanelUpdate(items, 'mood', { value: null }), null);
  assert.equal(validatePanelUpdate(items, 'mood', { options: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }],
    value: 'y' }), null);
  assert.equal(validatePanelUpdate(items, 'loop', { value: true }), null, 'an item inside a row');
  assert.equal(validatePanelUpdate(items, 'status', { text: 'Stopped' }), null);
  assert.equal(validatePanelUpdate(items, 'head', { text: 'New' }), null);
  assert.equal(validatePanelUpdate(items, 'go', { pressed: true, label: undefined }), null, 'undefined is left out');
  const fails = [
    ['nope', { value: 1 }, /no item "nope"/],
    ['Bad', { value: 1 }, /id: 1–32/],
    ['level', null, /props: an object/],
    ['level', [1], /props: an object/],
    ['level', { type: 'button' }, /props\.type: can't be changed/],
    ['level', { id: 'x' }, /props\.id: can't be changed/],
    ['transport', { items: [] }, /props\.items: can't be changed/],
    ['level', { colour: 'red' }, /a slider has no field colour/],
    ['level', { min: 200 }, /min: must be below max/],
    ['on', { value: 'yes' }, /value: is true or false/],
    ['mood', { value: 'nope' }, /value: is one of the options/],
    ['mood', { options: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }] }, /value: is one of the options/],
    ['status', { text: '' }, /text: is required text/],
    ['prev', { style: 'huge' }, /style:/],
  ];
  for (const [id, props, re] of fails) {
    const r = validatePanelUpdate(items, id, props);
    assert.ok(r, `${id} ${JSON.stringify(props)} should fail`);
    assert.equal(r.code, 'invalid');
    assert.match(r.message, re, r.message);
  }
  // without a panel only the shape is checked
  assert.equal(validatePanelUpdate(null, 'anything', { whatever: 1 }), null);
  assert.equal(validatePanelUpdate(null, 'x', { id: 'y' }).code, 'invalid');
  assert.equal(validatePanelUpdate([], 'x', {}).code, 'invalid', 'an empty panel has no items');
});

// ---------- the SDK helper, against the fake host ----------

function panelHost(extra = {}) {
  const calls = [];
  const host = new FakeHost({
    autoWelcome: { api: '1.1', rig: '2.2.0', grants: { panel: true } },
    methods: {
      'panel.set': (a) => { calls.push(['set', a]); return null; },
      'panel.update': (a) => { calls.push(['update', a]); return null; },
      ...extra,
    },
  });
  return { host, calls };
}
const plugin = (host) => createPlugin({ id: 'com.example.hello-panel', version: '1.0.0', api: '1.1',
  channel: host.channel });

test('rig.panel: set, update, and the copy it keeps', async () => {
  const { host, calls } = panelHost();
  const rig = plugin(host);
  await rig.start();
  assert.equal(host.sent[0].api, '1.1');
  assert.equal(rig.panel.items, null);
  assert.equal(await rig.panel.set(PANEL_ITEMS), null);
  assert.deepEqual(rig.panel.items, PANEL_ITEMS);
  assert.equal(await rig.panel.update('level', { value: 60, valueText: '60 %' }), null);
  assert.equal(await rig.panel.update('loop', { value: true }), null);
  assert.deepEqual(calls.map((c) => c[0]), ['set', 'update', 'update']);
  assert.deepEqual(calls[1][1], { id: 'level', props: { value: 60, valueText: '60 %' } });
  const now = rig.panel.items;
  assert.equal(now.find((i) => i.id === 'level').value, 60);
  assert.equal(now.find((i) => i.id === 'transport').items[1].value, true);
  // the copy is a copy
  now[0].text = 'changed';
  assert.equal(rig.panel.items[0].text, 'Ambient');
  // set and update without awaiting: in order, and the update is checked against the set before it
  const a = rig.panel.set([{ type: 'toggle', id: 'x', label: 'X', value: false }]);
  const b = rig.panel.update('x', { value: true });
  await Promise.all([a, b]);
  assert.deepEqual(calls.slice(3).map((c) => c[0]), ['set', 'update']);
  assert.deepEqual(host.invalid, []);
});

test('rig.panel: mistakes fail here, with nothing sent', async () => {
  const { host } = panelHost();
  const rig = plugin(host);
  await rig.start();
  const before = host.sent.length;
  await assert.rejects(rig.panel.set([{ type: 'heading', text: 'x', colour: 'red' }]),
    (e) => e instanceof RigError && e.code === 'invalid' && /^panel\.set: items\[0\]\.colour/.test(e.message));
  await assert.rejects(rig.panel.set(Array.from({ length: 49 }, (_, i) => btn(`b${i}`))),
    (e) => e.code === 'too-large');
  await assert.rejects(rig.panel.update('x', { type: 'toggle' }), (e) => e.code === 'invalid');
  await rig.panel.set([btn('go')]);
  const afterSet = host.sent.length;
  await assert.rejects(rig.panel.update('nope', { label: 'x' }), (e) => /no item "nope"/.test(e.message));
  await assert.rejects(rig.panel.update('go', { value: true }), (e) => /a button has no field value/.test(e.message));
  assert.equal(afterSet, before + 1);
  assert.equal(host.sent.length, afterSet);
  assert.deepEqual(host.invalid, []);
});

test('rig.panel: before any set, update goes to Rig, which answers', async () => {
  const { host, calls } = panelHost({
    'panel.update': () => { throw Object.assign(new Error('no panel.set yet'), { code: 'invalid' }); },
  });
  const rig = plugin(host);
  await rig.start();
  await assert.rejects(rig.panel.update('go', { label: 'x' }),
    (e) => e.code === 'invalid' && /no panel/.test(e.message));
  assert.deepEqual(calls, []);
});

test('rig.panel: a refused set or update leaves the copy as it was', async () => {
  let refuse = false;
  const no = () => {
    if (refuse) throw Object.assign(new Error('slow down'), { code: 'rate-limited' });
    return null;
  };
  const { host } = panelHost({ 'panel.set': no, 'panel.update': no });
  const rig = plugin(host);
  await rig.start();
  await rig.panel.set([btn('a')]);
  refuse = true;
  await assert.rejects(rig.panel.set([btn('b')]), (e) => e.code === 'rate-limited');
  assert.deepEqual(rig.panel.items, [btn('a')]);
  await assert.rejects(rig.panel.update('a', { label: 'New' }), (e) => e.code === 'rate-limited');
  assert.equal(rig.panel.items[0].label, 'B');
});

test('rig.panel: onInput (all, or one id), onShown and shown', async () => {
  const { host } = panelHost();
  const rig = plugin(host);
  await rig.start();
  const all = [];
  const level = [];
  const shown = [];
  const offAll = rig.panel.onInput((d) => all.push(d));
  rig.panel.onInput('level', (d) => level.push(d.value));
  rig.panel.onShown((s) => shown.push(s));
  assert.equal(rig.panel.shown, null);
  host.send({ t: 'event', name: 'panel.shown', data: { shown: true } });
  host.send({ t: 'event', name: 'panel.input', data: { id: 'go' } });
  host.send({ t: 'event', name: 'panel.input', data: { id: 'level', value: 30 } });
  host.send({ t: 'event', name: 'panel.input', data: { id: 'level', value: 35 } });
  await tick(5);
  assert.deepEqual(all, [{ id: 'go' }, { id: 'level', value: 30 }, { id: 'level', value: 35 }]);
  assert.deepEqual(level, [30, 35]);
  assert.deepEqual(shown, [true]);
  assert.equal(rig.panel.shown, true);
  offAll();
  host.send({ t: 'event', name: 'panel.shown', data: { shown: false } });
  host.send({ t: 'event', name: 'panel.input', data: { id: 'level', value: 40 } });
  await tick(5);
  assert.equal(all.length, 3);
  assert.deepEqual(level, [30, 35, 40]);
  assert.deepEqual(shown, [true, false]);
  assert.equal(rig.panel.shown, false);
});

test('rig.panel: calls wait their turn under the SDK buckets, so Rig\'s are never exceeded', async () => {
  const times = [];
  const { host, calls } = panelHost({
    'panel.set': (a) => {
      times.push(Date.now());
      calls.push(['set', a]);
      return null;
    },
  });
  const rig = plugin(host);
  await rig.start();
  const rigBucket = { tokens: PANEL_LIMITS.setBurst, at: Date.now() };
  const t0 = Date.now();
  const n = PANEL_LIMITS.sdkSetBurst + 2;
  await Promise.all(Array.from({ length: n }, (_, i) => rig.panel.set([{ type: 'status', text: `n${i}` }])));
  assert.deepEqual(calls.map((c) => c[1].items[0].text), Array.from({ length: n }, (_, i) => `n${i}`), 'in order');
  // Rig's bucket (2 a second, burst 4) would have taken every one
  for (const t of times) {
    const refill = ((t - rigBucket.at) * PANEL_LIMITS.setPerSecond) / 1000;
    rigBucket.tokens = Math.min(PANEL_LIMITS.setBurst, rigBucket.tokens + refill);
    rigBucket.at = t;
    assert.ok(rigBucket.tokens >= 1, 'over Rig\'s panel.set bucket');
    rigBucket.tokens -= 1;
  }
  assert.ok(Date.now() - t0 >= 900, 'the last two waited');
  assert.deepEqual(rig.panel.items, [{ type: 'status', text: `n${n - 1}` }]);
});

test('rig.panel: a call still waiting when Rig stops the plugin answers stopped', async () => {
  const { host } = panelHost();
  const rig = plugin(host);
  await rig.start();
  const sets = Array.from({ length: PANEL_LIMITS.sdkSetBurst + 1 }, () => rig.panel.set([]));
  host.send({ t: 'stop', reason: 'disable' });
  const results = await Promise.allSettled(sets);
  assert.equal(results.at(-1).status, 'rejected');
  assert.equal(results.at(-1).reason.code, 'stopped');
  await host.next('bye');
});

// ---------- hello-panel ----------

test('hello-panel ships an exact copy of the SDK, validates, and its panel passes the checks', () => {
  const a = readFileSync(join(ROOT, 'sdk/js/rig-plugin.js'), 'utf8');
  assert.equal(readFileSync(join(ROOT, 'examples/hello-panel/rig-plugin.js'), 'utf8'), a);
  const r = validate(join(ROOT, 'examples/hello-panel'));
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
  const m = read('examples/hello-panel/manifest.json');
  assert.equal(m.api, '1.1');
  assert.equal(m.minRig, '2.2.0');
  assert.ok(summarizePermissions(m).includes('Adds a tab to Perform\'s sidebar'));
  for (const on of [false, true]) {
    const items = panelItems({ mood: 'deep', on, level: 35 });
    assert.equal(validatePanelItems(items), null);
    assert.equal(fromPlugin(setCall(items)).valid, true);
    assert.deepEqual(items.map((i) => i.type), ['heading', 'choice', 'toggle', 'slider', 'status']);
  }
  assert.equal(MOODS.length, 3);
  assert.equal(snapLevel(43), 45);
  assert.equal(snapLevel(-7), 0);
  assert.equal(snapLevel(1000), 100);
  assert.equal(statusLine({ mood: 'bright', on: true, level: 20 }), 'Bright, level 20 %');
  assert.equal(statusLine({ mood: 'calm', on: false, level: 20 }), 'Calm, off');
});

/** A host that also answers settings.set the way Rig does: it stores, answers, then sends settings.changed. */
function settingsHost({ welcome = {}, refuse = null } = {}) {
  const ref = {};
  const stored = { mood: 'calm', ...welcome };
  const made = panelHost({
    'settings.set': (a) => {
      ref.calls.push(['settings', a]);
      if (refuse) throw Object.assign(new Error(refuse), { code: 'invalid' });
      Object.assign(stored, a.values);
      setTimeout(() => ref.host.send({ t: 'event', name: 'settings.changed', data: { ...stored } }), 1);
      return null;
    },
  });
  made.host.autoWelcome = { ...made.host.autoWelcome, settings: { ...stored } };
  ref.host = made.host;
  ref.calls = made.calls;
  return { ...made, stored };
}

test('hello-panel: shows its panel with the stored mood and answers input with panel.update', async () => {
  const { host, calls, stored } = settingsHost({ welcome: { mood: 'deep' } });
  const rig = setup(plugin(host));
  await rig.start();
  await rig.showPanel();
  assert.deepEqual(calls[0][1].items, panelItems({ mood: 'deep', on: false, level: 40 }));
  const input = async (data, n) => {
    const before = calls.length;
    host.send({ t: 'event', name: 'panel.input', data });
    for (let i = 0; i < 100 && calls.length < before + n; i++) await tick(2);
    await tick(10); // anything more would show here
    return calls.slice(before).map((c) => (c[0] === 'settings' ? ['settings', c[1]] : c[1]));
  };
  // the mood is written as a setting first; the settings.changed Rig sends back changes nothing more
  assert.deepEqual(await input({ id: 'mood', value: 'bright' }, 3), [['settings', { values: { mood: 'bright' } }],
    { id: 'mood', props: { value: 'bright' } }, { id: 'status', props: { text: 'Bright, off' } }]);
  assert.equal(stored.mood, 'bright');
  assert.equal(rig.settings.mood, 'bright');
  assert.deepEqual(await input({ id: 'on', value: true }, 3), [
    { id: 'on', props: { value: true } }, { id: 'level', props: { disabled: false } },
    { id: 'status', props: { text: 'Bright, level 40 %' } }]);
  // a slider value between steps is corrected
  assert.deepEqual(await input({ id: 'level', value: 62.4 }, 2), [
    { id: 'level', props: { value: 60, valueText: '60 %' } }, { id: 'status', props: { text: 'Bright, level 60 %' } }]);
  // an option that isn't one is put back, and no setting is written
  assert.deepEqual(await input({ id: 'mood', value: 'loud' }, 2), [
    { id: 'mood', props: { value: 'bright' } }, { id: 'status', props: { text: 'Bright, level 60 %' } }]);
  // the user picks another mood in Settings › Plugins: the panel follows
  const before = calls.length;
  host.send({ t: 'event', name: 'settings.changed', data: { mood: 'calm' } });
  for (let i = 0; i < 100 && calls.length < before + 2; i++) await tick(2);
  assert.deepEqual(calls.slice(before).map((c) => c[1]), [{ id: 'mood', props: { value: 'calm' } },
    { id: 'status', props: { text: 'Calm, level 60 %' } }]);
  assert.deepEqual(rig.panelState, { mood: 'calm', on: true, level: 60 });
  assert.deepEqual(rig.panel.items, panelItems(rig.panelState));
  assert.deepEqual(host.invalid, []);
});

test('hello-panel: a refused mood setting puts the panel back', async () => {
  const { host, calls } = settingsHost({ refuse: 'mood: not one of the choices' });
  const rig = setup(plugin(host));
  await rig.start();
  await rig.showPanel();
  host.send({ t: 'event', name: 'panel.input', data: { id: 'mood', value: 'deep' } });
  for (let i = 0; i < 100 && calls.length < 4; i++) await tick(2);
  assert.deepEqual(calls.slice(1).map((c) => c[1]), [{ values: { mood: 'deep' } },
    { id: 'mood', props: { value: 'calm' } }, { id: 'status', props: { text: 'Calm, off' } }]);
  assert.equal(rig.panelState.mood, 'calm');
  const log = await host.next((m) => m.t === 'log');
  assert.match(log.text, /settings: mood: not one of the choices/);
});

// ---------- settings.set ----------

test('validateSettingsValues: shape only', () => {
  assert.equal(validateSettingsValues({ mood: 'calm' }), null);
  assert.equal(validateSettingsValues({ a: 1.5, b: true, c: null, d: { verse: 1 }, e: '', f_2: 'x' }), null);
  assert.equal(validateSettingsValues(Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`k${i}`, 1]))), null);
  const fails = [
    [null, /values: an object/],
    [['mood'], /values: an object/],
    [{}, /1–32 keys \(this has 0\)/],
    [{ a: undefined }, /this has 0/],
    [Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, 1])), /this has 33/],
    [{ '1x': 1 }, /values\.1x: not a setting key/],
    [{ 'a-b': 1 }, /not a setting key/],
    [{ a: [1] }, /a setting value is/],
    [{ a: NaN }, /a setting value is/],
  ];
  for (const [values, re] of fails) {
    const r = validateSettingsValues(values);
    assert.equal(r && r.code, 'invalid', JSON.stringify(values));
    assert.match(r.message, re);
  }
});

test('messages schema: settings.set', () => {
  const c = (values) => fromPlugin({ v: 1, t: 'call', id: 1, method: 'settings.set', args: { values } }).valid;
  assert.equal(c({ mood: 'calm' }), true);
  assert.equal(c({ a: null, b: 2, c: false, d: { x: 'y' } }), true);
  assert.equal(c({}), false);
  assert.equal(c(Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, 1]))), false);
  assert.equal(c({ '1x': 1 }), false);
  assert.equal(c({ a: [1] }), false);
  assert.equal(fromPlugin({ v: 1, t: 'call', id: 1, method: 'settings.set', args: {} }).valid, false);
  assert.equal(METHODS['settings.set'], 'plugin');
});

test('rig.setSettings: checks the shape here, sends, and paces under Rig\'s bucket', async () => {
  const times = [];
  const sent = [];
  const { host } = panelHost({ 'settings.set': (a) => { times.push(Date.now()); sent.push(a); return null; } });
  const rig = plugin(host);
  await rig.start();
  const before = host.sent.length;
  await assert.rejects(rig.setSettings({}), (e) => e instanceof RigError && e.code === 'invalid' &&
    /^settings\.set: values: 1–32 keys/.test(e.message));
  await assert.rejects(rig.setSettings({ 'bad key': 1 }), (e) => e.code === 'invalid');
  assert.equal(host.sent.length, before);
  const n = PANEL_LIMITS.sdkSettingsSetBurst + 2;
  const t0 = Date.now();
  await Promise.all(Array.from({ length: n }, (_, i) => rig.setSettings({ n: i })));
  assert.deepEqual(sent.map((a) => a.values.n), Array.from({ length: n }, (_, i) => i), 'in order');
  const bucket = { tokens: PANEL_LIMITS.settingsSetBurst, at: t0 };
  for (const t of times) {
    bucket.tokens = Math.min(PANEL_LIMITS.settingsSetBurst,
      bucket.tokens + ((t - bucket.at) * PANEL_LIMITS.settingsSetPerSecond) / 1000);
    bucket.at = t;
    assert.ok(bucket.tokens >= 1, 'over Rig\'s settings.set bucket');
    bucket.tokens -= 1;
  }
  assert.ok(Date.now() - t0 >= 450, 'the last two waited');
  assert.deepEqual(host.invalid, []);
});

test('mini (API 1.5): on up to four items, in rows too, never on a heading or a row', () => {
  const b = (id, mini = true) => ({ type: 'button', id, label: id, mini });
  const four = [{ type: 'status', id: 's', text: 'x', mini: true }, b('a'), { type: 'row', items: [b('c'), b('d'), b('e', false)] }];
  assert.equal(validatePanelItems(four), null);
  assert.equal(validatePanelItems([...four, b('f')])?.code, 'invalid', 'a fifth');
  assert.equal(validatePanelUpdate(four, 'e', { mini: true })?.code, 'invalid', 'a fifth by an update');
  assert.equal(validatePanelUpdate(four, 'a', { mini: false }), null);
  assert.equal(validatePanelItems([{ type: 'heading', text: 'x', mini: true }])?.code, 'invalid');
  assert.equal(validatePanelItems([b('a', 'yes')])?.code, 'invalid');
});
