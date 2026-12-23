// spec/api.md, spec/permissions.md, the two schemas and the SDK must agree with each other.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MESSAGE_TYPES, METHODS, EVENTS, ERROR_CODES, LIMITS, API_VERSION } from '../sdk/js/rig-plugin.js';
import { API_VERSION as RIGP_API } from '../tools/rigp.mjs';

const text = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const api = text('spec/api.md');
const perms = text('spec/permissions.md');
const manifest = JSON.parse(text('spec/manifest.schema.json'));
const messages = JSON.parse(text('spec/messages.schema.json'));

/** Rows of the first table after a heading, as arrays of cells. */
function table(md, heading) {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => l.trim() === heading);
  assert.ok(start >= 0, `heading "${heading}" not found`);
  let i = start + 1;
  while (i < lines.length && !lines[i].startsWith('|')) i++;
  const rows = [];
  for (i += 2; i < lines.length && lines[i].startsWith('|'); i++) {
    rows.push(lines[i].split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim()));
  }
  return rows;
}
const ticked = (cell) => /^`([^`]+)`/.exec(cell)[1];
const sorted = (xs) => [...new Set(xs)].sort();

test('message types: api.md = messages schema = SDK', () => {
  const doc = table(api, '### 8.2 Message types').map((r) => ticked(r[0]));
  assert.deepEqual(sorted(doc), sorted(messages.properties.t.enum));
  assert.deepEqual(sorted(MESSAGE_TYPES), sorted(messages.properties.t.enum));
  // every message type with fields has a $def the schema applies
  const applied = messages.allOf.flatMap((b) => b.if.properties.t.const || b.if.properties.t.enum);
  assert.deepEqual(sorted([...applied, 'bye']), sorted(messages.properties.t.enum));
});

test('methods: api.md = messages schema = SDK, with the same directions', () => {
  const rows = table(api, '### 9.1 Method index');
  const doc = rows.map((r) => ticked(r[0]));
  assert.equal(doc.length, new Set(doc).size, 'a method is listed twice');
  assert.deepEqual(sorted(doc), sorted(messages.$defs.call.properties.method.enum));
  assert.deepEqual(sorted(Object.keys(METHODS)), sorted(doc));
  for (const [method, way] of rows.map((r) => [ticked(r[0]), r[1]])) {
    const expected = METHODS[method] === 'host' ? 'host → plugin' : 'plugin → host';
    assert.equal(way, expected, method);
  }
  // each method is documented in §9.2–9.4 as **`method {`**
  for (const m of doc) assert.ok(api.includes(`**\`${m} {`), `${m} has no description in §9`);
});

test('method args in the schema exist only for known methods', () => {
  const known = new Set(messages.$defs.call.properties.method.enum);
  for (const block of messages.$defs.call.allOf) {
    const c = block.if.properties.method;
    for (const m of c.enum || [c.const]) assert.ok(known.has(m), m);
  }
  for (const name of Object.keys(messages.$defs).filter((k) => k.startsWith('args.'))) {
    const used = JSON.stringify(messages.$defs.call.allOf).includes(`#/$defs/${name}"`);
    assert.ok(used, `${name} is defined but unused`);
  }
});

test('events: api.md = messages schema = SDK', () => {
  const topics = messages.$defs.topic.enum;
  const doc = table(api, '### 10.1 Event index').map((r) => ticked(r[0]))
    .flatMap((e) => (e === 'state.<topic>' ? topics.map((t) => `state.${t}`) : [e]));
  assert.deepEqual(sorted(doc), sorted(EVENTS));
  const [fixed, pattern] = messages.$defs.event.properties.name.anyOf;
  const re = new RegExp(pattern.pattern, 'u');
  const fromSchema = [...fixed.enum, ...topics.map((t) => `state.${t}`).filter((n) => re.test(n))];
  assert.deepEqual(sorted(fromSchema), sorted(EVENTS));
  assert.equal(re.test('state.nope'), false);
});

test('error codes: api.md = messages schema = SDK', () => {
  const doc = table(api, '### 11.1 Error codes').map((r) => ticked(r[0]));
  assert.deepEqual(sorted(doc), sorted(messages.$defs.errorCode.enum));
  assert.deepEqual(sorted(ERROR_CODES), sorted(doc));
  assert.equal(doc.length, 16); // 1.0's 14, 1.2's refused and 1.4's edited
});

test('manifest fields and setting types: api.md = manifest schema', () => {
  const fields = table(api, '### 4.1 Fields').map((r) => ticked(r[0]));
  assert.deepEqual(sorted(fields), sorted(Object.keys(manifest.properties)));
  const types = table(api, '### 5.1 Field types').map((r) => ticked(r[0]));
  assert.deepEqual(sorted(types), sorted(manifest.$defs.setting.properties.type.enum));
  const required = table(api, '### 4.1 Fields').filter((r) => r[1] === 'yes').map((r) => ticked(r[0]));
  assert.deepEqual(sorted(required), sorted(manifest.required));
});

test('permissions: api.md = permissions.md = manifest schema', () => {
  const schemaNames = sorted([...Object.keys(manifest.$defs.importerPermissions.properties),
    ...Object.keys(manifest.$defs.integrationPermissions.properties)]);
  const apiNames = table(api, '## 13. Permissions').map((r) => ticked(r[0]));
  assert.deepEqual(sorted(apiNames), schemaNames);
  const docNames = [...perms.matchAll(/^### `([^`]+)`$/gm)].map((m) => m[1]);
  assert.deepEqual(sorted(docNames), schemaNames);
});

test('definitions shared by both schemas are identical', () => {
  for (const name of ['apiVersion', 'id', 'semver', 'rigVersion', 'relPath', 'outKind', 'topic', 'actionName',
    'exportName']) {
    assert.deepEqual(messages.$defs[name], manifest.$defs[name], name);
  }
  assert.deepEqual(manifest.$defs.integrationPermissions.properties.read.items, { $ref: '#/$defs/topic' });
});

test('SDK limits match the schema and the spec', () => {
  assert.equal(messages.$defs.status.properties.text.maxLength, LIMITS.statusText);
  assert.equal(messages.$defs.log.properties.text.maxLength, LIMITS.logText);
  assert.equal(messages.$defs['args.ui.notify'].properties.text.maxLength, LIMITS.notifyText);
  assert.ok(api.includes('**64 KiB** (65 536 bytes'));
  assert.equal(LIMITS.messageBytes, 65536);
  assert.equal(API_VERSION, '1.6');
  assert.equal(RIGP_API, API_VERSION);
  assert.ok(api.startsWith(`# Worship Rig plugin API ${API_VERSION}`));
});

test('status and progress states in api.md match the schema', () => {
  for (const s of messages.$defs.statusState.enum) assert.ok(api.includes(`\`${s}\``), s);
  for (const s of messages.$defs.progress.properties.state.enum) assert.ok(api.includes(`\`${s}\``), s);
  for (const s of messages.$defs.progressItem.properties.state.enum) assert.ok(api.includes(`\`${s}\``), s);
});
