// The SDK over a fake channel. FakeHost checks every message the SDK sends against messages.schema.json.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createPlugin, webkitChannel, RigError, LIMITS, ERROR_CODES, TokenBucket, cleanText }
  from '../sdk/js/rig-plugin.js';
import { FakeHost, tick } from './lib/fake-host.mjs';

const ID = 'com.example.test';

async function started(hostOpts = {}, pluginOpts = {}) {
  const host = new FakeHost({ autoWelcome: {}, ...hostOpts });
  const rig = createPlugin({ id: ID, version: '1.0.0', channel: host.channel, ...pluginOpts });
  await rig.start();
  return { host, rig };
}

function clean(host) {
  assert.deepEqual(host.invalid, [], 'every message the SDK sent should match the schema');
}

test('start sends hello and resolves with welcome', async () => {
  const host = new FakeHost();
  const rig = createPlugin({ id: ID, version: '1.2.0', channel: host.channel });
  assert.equal(rig.state, 'new');
  const p = rig.start();
  const hello = await host.next('hello');
  assert.deepEqual(hello, { v: 1, t: 'hello', api: '1.0', id: ID, version: '1.2.0' });
  host.send({ t: 'welcome', api: '1.3', rig: '2.0.1', grants: { read: [{ h: 'h1', label: 'x' }] },
    settings: { a: 1 }, limits: { chunk: 1024 } });
  const w = await p;
  assert.equal(w.rig, '2.0.1');
  assert.equal(rig.state, 'running');
  assert.deepEqual(rig.settings, { a: 1 });
  assert.deepEqual(rig.grants.read, [{ h: 'h1', label: 'x' }]);
  assert.equal(rig.limits.chunk, 1024);
  await assert.rejects(rig.start(), (e) => e.code === 'busy');
  clean(host);
});

test('createPlugin needs id and version, and a channel outside Rig', () => {
  assert.throws(() => createPlugin({ id: ID }), TypeError);
  assert.throws(() => createPlugin({ id: ID, version: '1.0.0' }), (e) => e instanceof RigError && e.code === 'failed');
});

test('start times out without a welcome, and refuses another major', async () => {
  const host = new FakeHost();
  const rig = createPlugin({ id: ID, version: '1.0.0', channel: host.channel });
  await assert.rejects(rig.start({ timeoutMs: 20 }), (e) => e.code === 'timeout');

  const host2 = new FakeHost({ autoWelcome: { api: '2.0' } });
  const rig2 = createPlugin({ id: ID, version: '1.0.0', channel: host2.channel });
  await assert.rejects(rig2.start(), (e) => e.code === 'api-version');
});

test('call resolves with the value, or rejects with a typed RigError', async () => {
  const { host, rig } = await started({ methods: {
    'rig.info': () => ({ rig: '2.0.0', api: '1.0', methods: ['rig.info'] }),
    'fs.stat': () => { throw Object.assign(new Error('not granted'), { code: 'scope' }); },
    'storage.get': (a, m) => { host.send({ t: 'result', id: m.id, ok: false, error: { code: 'brand-new', message: 'x' } }); },
  } });
  assert.deepEqual(await rig.call('rig.info'), { rig: '2.0.0', api: '1.0', methods: ['rig.info'] });
  await assert.rejects(rig.call('fs.stat', { h: 'h1' }), (e) => e instanceof RigError && e.code === 'scope' &&
    e.message === 'not granted');
  // a code this SDK doesn't know becomes 'failed'
  await assert.rejects(rig.call('storage.get', { key: 'k' }), (e) => e.code === 'failed');
  clean(host);
});

test('call ids are unique and results are matched by id', async () => {
  const { host, rig } = await started({ methods: { 'storage.get': () => undefined } });
  const a = rig.call('storage.get', { key: 'a' });
  const b = rig.call('storage.get', { key: 'b' });
  const calls = host.sent.filter((m) => m.t === 'call');
  assert.notEqual(calls[0].id, calls[1].id);
  host.send({ t: 'result', id: calls[1].id, ok: true, value: 'B' });
  host.send({ t: 'result', id: calls[0].id, ok: true, value: 'A' });
  assert.deepEqual(await Promise.all([a, b]), ['A', 'B']);
  host.send({ t: 'result', id: 999, ok: true, value: 'stray' }); // ignored
  await tick(5);
  clean(host);
});

test('call timeouts, cancellation, and unknown methods', async () => {
  const { host, rig } = await started({ methods: { 'storage.get': () => undefined } });
  await assert.rejects(rig.call('storage.get', { key: 'k' }, { timeoutMs: 10 }), (e) => e.code === 'timeout');
  const late = host.sent.filter((m) => m.t === 'call').at(-1);
  host.send({ t: 'result', id: late.id, ok: true, value: 'late' }); // ignored, no throw
  const ctrl = new AbortController();
  const p = rig.call('storage.get', { key: 'k' }, { signal: ctrl.signal });
  ctrl.abort();
  await assert.rejects(p, (e) => e.code === 'cancelled');
  await assert.rejects(rig.call('storage.get', {}, { signal: AbortSignal.abort() }), (e) => e.code === 'cancelled');
  await assert.rejects(rig.call('fs.delete', {}), (e) => e.code === 'unknown-method');
  await assert.rejects(rig.call('importer.scan', {}), (e) => e.code === 'unknown-method'); // host → plugin only
  clean(host);
});

test('convert and out.commit have no default timeout; other calls do', async () => {
  const { host, rig } = await started({ methods: { convert: () => undefined, 'storage.get': () => undefined } },
    { callTimeoutMs: 15 });
  let settled = false;
  rig.call('convert', { src: 'h1', dst: 'o1:a.m4a', format: 'aac' }).then(() => { settled = true; }, () => {
    settled = true;
  });
  await assert.rejects(rig.call('storage.get', { key: 'k' }), (e) => e.code === 'timeout');
  await tick(30);
  assert.equal(settled, false);
  clean(host);
});

test('messages over 64 KiB are refused locally; out.write may carry one chunk', async () => {
  const { host, rig } = await started({ methods: { 'storage.set': () => true, 'out.write': () => true } });
  await assert.rejects(rig.call('storage.set', { key: 'k', value: 'x'.repeat(70000) }), (e) => e.code === 'too-large');
  const chunk = Buffer.alloc(1048576, 7).toString('base64');
  assert.equal(await rig.call('out.write', { out: 'o1', path: 'a.wav', b64: chunk }), true);
  const tooBig = Buffer.alloc(1048576 + 65536, 7).toString('base64');
  await assert.rejects(rig.call('out.write', { out: 'o1', path: 'a.wav', b64: tooBig }), (e) => e.code === 'too-large');
  clean(host);
});

test('host calls go to handlers; errors map to codes; unhandled methods are unknown-method', async () => {
  const { host, rig } = await started();
  rig.handle('importer.scan', async (args) => ({ items: [{ key: 'k1', name: 'x', out: 'samples', bytes: 1 }],
    roots: args.roots }));
  rig.handle('action.invoke', () => { throw new RigError('busy', 'not now'); });
  rig.handle('importer.import', () => { throw new Error('disk on fire'); });
  const r1 = await host.call('importer.scan', { roots: ['h1'] });
  assert.equal(r1.ok, true);
  assert.deepEqual(r1.value.roots, ['h1']);
  const r2 = await host.call('action.invoke', { name: 'next' });
  assert.deepEqual(r2.error, { code: 'busy', message: 'not now' });
  const r3 = await host.call('importer.import', { keys: ['k1'], out: 'o1' });
  assert.deepEqual(r3.error, { code: 'failed', message: 'disk on fire' });
  const host2 = new FakeHost({ autoWelcome: {} });
  const rig2 = createPlugin({ id: ID, version: '1.0.0', channel: host2.channel });
  await rig2.start();
  const r4 = await host2.call('importer.scan', { roots: ['h1'] });
  assert.equal(r4.error.code, 'unknown-method');
  assert.throws(() => rig.handle('fs.list', () => {}), TypeError);
  assert.throws(() => rig.handle('settings.migrate', () => {}), TypeError);
  clean(host);
});

test('importer.cancel aborts the running scan; the scan answers cancelled', async () => {
  const { host, rig } = await started();
  let cancelHandlerRan = false;
  rig.handle('importer.scan', (args, { signal }) => new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve({ items: [] }));
  }));
  rig.handle('importer.cancel', () => { cancelHandlerRan = true; });
  const scan = host.call('importer.scan', { roots: ['h1'] });
  await tick(5);
  const cancel = await host.call('importer.cancel', {});
  assert.equal(cancel.ok, true);
  assert.equal(cancelHandlerRan, true);
  const r = await scan;
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'cancelled');
  clean(host);
});

test('settings.migrate runs before welcome; the default keeps the values', async () => {
  const host = new FakeHost();
  const rig = createPlugin({ id: ID, version: '2.0.0', channel: host.channel,
    migrate: (from, to, v) => ({ seconds: v.minutes * 60, from, to }) });
  const p = rig.start();
  await host.next('hello');
  const r = await host.call('settings.migrate', { from: 1, to: 2, values: { minutes: 2 } });
  assert.deepEqual(r.value, { values: { seconds: 120, from: 1, to: 2 } });
  host.send({ t: 'welcome', api: '1.0', rig: '2.0.0', grants: {}, settings: r.value.values, limits: {} });
  await p;
  assert.equal(rig.settings.seconds, 120);

  const { host: h2 } = await started();
  const r2 = await h2.call('settings.migrate', { from: 1, to: 3, values: { a: 1 } });
  assert.deepEqual(r2.value, { values: { a: 1 } });

  const h3 = new FakeHost({ autoWelcome: {} });
  const rig3 = createPlugin({ id: ID, version: '1.0.0', channel: h3.channel,
    migrate: () => { throw new RigError('invalid', 'cannot read v1'); } });
  await rig3.start();
  const r3 = await h3.call('settings.migrate', { from: 1, to: 2, values: {} });
  assert.deepEqual(r3.error, { code: 'invalid', message: 'cannot read v1' });
  clean(host);
});

test('events reach listeners by name and by *; settings.changed updates settings', async () => {
  const { host, rig } = await started();
  const seen = [];
  const off = rig.on('system.wake', (d, n) => seen.push([n, d]));
  rig.on('*', (d, n) => seen.push(['*', n]));
  rig.on('settings.changed', () => { throw new Error('a bad listener does not break others'); });
  host.send({ t: 'event', name: 'system.wake' });
  host.send({ t: 'event', name: 'settings.changed', data: { padSeconds: 30 } });
  await tick(5);
  assert.deepEqual(seen, [['system.wake', null], ['*', 'system.wake'], ['*', 'settings.changed']]);
  assert.deepEqual(rig.settings, { padSeconds: 30 });
  off();
  host.send({ t: 'event', name: 'system.wake' });
  await tick(5);
  assert.equal(seen.filter((s) => s[0] === 'system.wake').length, 1);
  assert.ok(host.sent.some((m) => m.t === 'log' && /bad listener/.test(m.text)));
  clean(host);
});

test('ping gets a pong with the same n; junk and unknown types are ignored', async () => {
  const { host } = await started();
  host.send({ t: 'ping', n: 41 });
  const pong = await host.next('pong');
  assert.equal(pong.n, 41);
  host.send('not json');
  host.send(JSON.stringify({ v: 2, t: 'ping', n: 1 }));
  host.send({ t: 'some-future-type' });
  host.send({ t: 'event' });
  await tick(5);
  assert.equal(host.sent.filter((m) => m.t === 'pong').length, 1);
  clean(host);
});

test('stop: pending calls fail with stopped, onStop runs, then bye; later calls fail', async () => {
  const { host, rig } = await started({ methods: { 'rig.info': () => undefined } });
  rig.handle('importer.scan', (a, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')));
  }));
  const pending = rig.call('rig.info');
  host.call('importer.scan', { roots: ['h1'] });
  let reason = null;
  rig.onStop(async (r) => { reason = r.reason; });
  host.send({ t: 'stop', reason: 'disable' });
  await assert.rejects(pending, (e) => e.code === 'stopped');
  const bye = await host.next('bye');
  assert.deepEqual(bye, { v: 1, t: 'bye' });
  assert.equal(reason, 'disable');
  assert.equal(rig.state, 'stopped');
  await assert.rejects(rig.call('rig.info'), (e) => e.code === 'stopped');
  host.send({ t: 'stop', reason: 'again' });
  await tick(5);
  assert.equal(host.sent.filter((m) => m.t === 'bye').length, 1);
  clean(host);
});

test('stop: a slow onStop handler gets 1.5 s, then bye goes anyway', async () => {
  const { host, rig } = await started();
  rig.onStop(() => new Promise(() => {}));
  const t0 = Date.now();
  host.send({ t: 'stop', reason: 'quit' });
  await host.next('bye', 4000);
  const took = Date.now() - t0;
  assert.ok(took >= LIMITS.stopGraceMs - 50 && took < 2000, `took ${took} ms`);
});

test('stop before welcome rejects start', async () => {
  const host = new FakeHost();
  const rig = createPlugin({ id: ID, version: '1.0.0', channel: host.channel });
  const p = rig.start();
  await host.next('hello');
  host.send({ t: 'stop', reason: 'api-version' });
  await assert.rejects(p, (e) => e.code === 'stopped');
});

test('status clips to 80 characters; log to 2048 and 20 a second', async () => {
  const { host, rig } = await started();
  rig.status('ok', 'x'.repeat(100));
  rig.status('connecting');
  for (let i = 0; i < 25; i++) rig.log('info', `line ${i}`, { i });
  rig.log('warn', 'y'.repeat(3000)); // dropped: over 20 this second
  const statuses = host.sent.filter((m) => m.t === 'status');
  assert.equal([...statuses[0].text].length, 80);
  assert.equal(statuses[1].text, undefined);
  const logs = host.sent.filter((m) => m.t === 'log');
  assert.equal(logs.length, 20);
  assert.equal(logs[0].text, 'line 0 {"i":0}');
  assert.equal(rig.droppedLogs, 6);
  await tick(1010);
  rig.log('warn', 'y'.repeat(3000));
  assert.equal([...host.sent.at(-1).text].length, 2048);
  clean(host);
});

test('progress is sent at most 10 a second, the latest report winning', async () => {
  const { host, rig } = await started();
  for (let i = 1; i <= 5; i++) rig.progress({ state: 'scanning', done: i, total: 5 });
  let progress = host.sent.filter((m) => m.t === 'progress');
  assert.equal(progress.length, 1);
  assert.equal(progress[0].done, 1);
  await tick(150);
  progress = host.sent.filter((m) => m.t === 'progress');
  assert.equal(progress.length, 2);
  assert.equal(progress[1].done, 5);
  clean(host);
});

test('storage and settings helpers', async () => {
  const store = new Map();
  const { host, rig } = await started({ methods: {
    'storage.get': ({ key }) => (store.has(key) ? store.get(key) : null),
    'storage.set': ({ key, value }) => { store.set(key, value); return null; },
    'settings.get': () => ({ padSeconds: 90 }),
  } });
  await rig.storage.set('last', { n: 1 });
  assert.deepEqual(await rig.storage.get('last'), { n: 1 });
  assert.equal(await rig.storage.get('nope'), null);
  await rig.storage.set('gone');
  assert.equal(store.get('gone'), null);
  assert.deepEqual(await rig.refreshSettings(), { padSeconds: 90 });
  assert.deepEqual(rig.settings, { padSeconds: 90 });
  clean(host);
});

test('webkitChannel posts JSON text to rigPlugin and installs __rigPlugin.receive', async () => {
  const posted = [];
  const g = { webkit: { messageHandlers: { rigPlugin: { postMessage: (t) => posted.push(t) } } } };
  const ch = webkitChannel(g);
  g.__rigPlugin.receive('early');
  const got = [];
  ch.onMessage((t) => got.push(t));
  g.__rigPlugin.receive('late');
  assert.deepEqual(got, ['early', 'late']);
  ch.send('{"v":1}');
  assert.deepEqual(posted, ['{"v":1}']);
  assert.throws(() => webkitChannel({}), (e) => e.code === 'failed');

  // and end to end through it
  const g2 = { webkit: { messageHandlers: { rigPlugin: { postMessage: (t) => {
    const m = JSON.parse(t);
    if (m.t === 'hello') {
      setImmediate(() => g2.__rigPlugin.receive(JSON.stringify({ v: 1, t: 'welcome', api: '1.0', rig: '2.0.0',
        grants: {}, settings: {}, limits: {} })));
    }
  } } } } };
  const rig = createPlugin({ id: ID, version: '1.0.0', channel: webkitChannel(g2) });
  assert.equal((await rig.start()).rig, '2.0.0');
});

test('RigError keeps known codes and maps others to failed', () => {
  for (const c of ERROR_CODES) assert.equal(new RigError(c).code, c);
  assert.equal(new RigError('nope', 'm').code, 'failed');
  assert.equal(new RigError('busy').message, 'busy');
});

// ---- review round 1 (S2, S3, N2, N11) ----

test('S2: TokenBucket starts full, refills continuously, caps at capacity, and says how long to wait', () => {
  let t = 0;
  const b = new TokenBucket(3, 2, () => t);
  assert.equal(b.take(), true);
  assert.equal(b.take(), true);
  assert.equal(b.take(), true);
  assert.equal(b.take(), false);
  assert.equal(b.waitMs(), 500);
  t = 250;
  assert.equal(b.take(), false); // half a token
  assert.equal(b.waitMs(), 250);
  t = 500;
  assert.equal(b.take(), true);
  t = 100000;
  for (let i = 0; i < 3; i++) assert.equal(b.take(), true);
  assert.equal(b.take(), false, 'never more than capacity');
  const n = new TokenBucket(LIMITS.notifyBurst, LIMITS.notifyPerSecond, () => t);
  assert.equal(n.take(), true);
  t += 9999;
  assert.equal(n.take(), false);
  t += 1;
  assert.equal(n.take(), true, 'one toast per 10 s');
});

test('S2: 300 quick calls are paced under Rig\'s 100/s burst 200 bucket, and all answered', async () => {
  const { host, rig } = await started({ bucket: true, methods: { 'rig.info': () => ({ rig: '2.0.0' }) } });
  const all = [];
  const t0 = Date.now();
  for (let i = 0; i < 300; i++) all.push(rig.call('rig.info'));
  assert.ok(rig.queued > 0, 'the SDK queues instead of sending all at once');
  const values = await Promise.all(all);
  // the sustained rate is pinned too (review R2-N4): what the burst leaves goes out at 90 a second, not faster
  const elapsed = Date.now() - t0;
  const floor = ((300 - LIMITS.sdkMessageBurst) / LIMITS.sdkMessagesPerSecond) * 1000 * 0.95;
  assert.ok(elapsed >= floor, `300 calls took ${elapsed} ms; at 90/s after a burst of 180 they need ${floor}`);
  assert.ok(elapsed < 4000, `300 calls took ${elapsed} ms`);
  assert.equal(values.length, 300);
  assert.deepEqual(host.overRate, [], 'no message went over the host bucket');
  assert.equal(host.sent.filter((m) => m.t === 'call').length, 300);
  clean(host);
});

test('S2: a second ui.notify within 10 s is refused locally with rate-limited', async () => {
  const { host, rig } = await started({ methods: { 'ui.notify': () => null } });
  assert.equal(await rig.call('ui.notify', { text: 'Imported 3 instruments' }), null);
  await assert.rejects(rig.call('ui.notify', { text: 'again' }), (e) => e.code === 'rate-limited');
  assert.equal(host.sent.filter((m) => m.method === 'ui.notify').length, 1, 'the refused toast never left the page');
  clean(host);
});

test('S2: result and pong go ahead of queued messages', async () => {
  const { host, rig } = await started();
  for (let i = 0; i < 200; i++) rig.status('ok', `s${i}`);
  assert.ok(rig.queued >= 200 - LIMITS.sdkMessageBurst, 'statuses past the burst wait (hello took a token too)');
  host.send({ t: 'ping', n: 7 });
  await tick(5);
  assert.ok(rig.queued > 1, 'statuses still queued when the ping arrived');
  await tick(400);
  assert.equal(rig.queued, 0);
  const order = host.sent.filter((m) => m.t === 'status' || m.t === 'pong').map((m) => m.t);
  assert.ok(order.indexOf('pong') < 200, 'pong jumped the queue');
  clean(host);
});

test('S1: Object.prototype names are not methods', async () => {
  const { host, rig } = await started();
  for (const name of ['constructor', 'toString', '__proto__', 'valueOf', 'hasOwnProperty']) {
    await assert.rejects(rig.call(name), (e) => e.code === 'unknown-method', name);
    assert.throws(() => rig.handle(name, () => {}), TypeError, name);
  }
  assert.equal(host.sent.filter((m) => m.t === 'call').length, 0);
});

test('N11: a call before start() has finished is invalid', async () => {
  const host = new FakeHost();
  const rig = createPlugin({ id: ID, version: '1.0.0', channel: host.channel });
  await assert.rejects(rig.call('rig.info'), (e) => e.code === 'invalid');
  const p = rig.start();
  await host.next('hello');
  await assert.rejects(rig.call('rig.info'), (e) => e.code === 'invalid');
  host.send({ t: 'welcome', api: '1.0', rig: '2.0.0', grants: {}, settings: {}, limits: {} });
  await p;
  assert.equal(host.sent.filter((m) => m.t === 'call').length, 0);
});

test('N11: garbage welcome fields become empty objects', async () => {
  const host = new FakeHost();
  const rig = createPlugin({ id: ID, version: '1.0.0', channel: host.channel });
  const p = rig.start();
  await host.next('hello');
  host.send({ t: 'welcome', api: '1.0', rig: '2.0.0', grants: null, settings: 'x', limits: [5] });
  await p;
  assert.deepEqual(rig.settings, {});
  assert.deepEqual(rig.grants, {});
  assert.deepEqual(rig.limits, {});
});

test('S3: a host call that repeats an unanswered id gets one result; 1 and "1" are different ids', async () => {
  const { host, rig } = await started();
  let release;
  const gate = new Promise((r) => { release = r; });
  let runs = 0;
  rig.handle('importer.scan', async () => { runs++; await gate; return { items: [] }; });
  host.send({ t: 'call', id: 1, method: 'importer.scan', args: { roots: [] } });
  host.send({ t: 'call', id: 1, method: 'importer.scan', args: { roots: [] } });
  host.send({ t: 'call', id: '1', method: 'importer.scan', args: { roots: [] } });
  await tick(5);
  release();
  await tick(5);
  assert.equal(runs, 2);
  const results = host.sent.filter((m) => m.t === 'result');
  assert.deepEqual(results.map((m) => m.id).sort(), [1, '1'].sort());
  assert.ok(host.sent.some((m) => m.t === 'log' && /repeated/.test(m.text)));
  // a result for an id the SDK never used, or a second result, changes nothing
  host.send({ t: 'result', id: 999, ok: true, value: 1 });
  clean(host);
});

test('S3: a result for a call already answered is ignored', async () => {
  const { host, rig } = await started({ methods: { 'rig.info': () => ({ rig: 'first' }) } });
  const v = await rig.call('rig.info');
  const id = host.sent.find((m) => m.t === 'call').id;
  host.send({ t: 'result', id, ok: true, value: { rig: 'second' } });
  await tick(5);
  assert.equal(v.rig, 'first');
});

test('N2: size is counted in UTF-8 bytes: 33 000 × "é" is too large though it is 33 000 UTF-16 units', async () => {
  const { host, rig } = await started({ methods: { 'storage.set': () => null } });
  await assert.rejects(rig.call('storage.set', { key: 'k', value: 'é'.repeat(33000) }), (e) => e.code === 'too-large');
  assert.equal(await rig.call('storage.set', { key: 'k', value: 'e'.repeat(33000) }), null);
  assert.equal(host.sent.filter((m) => m.method === 'storage.set').length, 1);
});

test('N2: a finished call removes its abort listener and clears its timer', async () => {
  const { rig } = await started({ methods: { 'rig.info': () => ({}) } });
  const listeners = new Set();
  const signal = {
    aborted: false,
    addEventListener: (type, fn) => listeners.add(fn),
    removeEventListener: (type, fn) => listeners.delete(fn),
  };
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const callTimers = new Set();
  globalThis.setTimeout = (fn, ms, ...a) => {
    const t = realSet(fn, ms, ...a);
    if (ms === 30000) callTimers.add(t);
    return t;
  };
  globalThis.clearTimeout = (t) => {
    callTimers.delete(t);
    return realClear(t);
  };
  try {
    await rig.call('rig.info', {}, { signal });
  } finally {
    globalThis.setTimeout = realSet;
    globalThis.clearTimeout = realClear;
  }
  assert.equal(listeners.size, 0, 'the abort listener was removed');
  assert.equal(callTimers.size, 0, 'the 30 s call timer was cleared');
});

test('N8: cleanText replaces control, separator and bidi characters and clips', () => {
  assert.equal(cleanText('a\nb\tc\u202Ed\u2066e\u0085f\u2028g', 100), 'a b c d e f g');
  assert.equal([...cleanText('é'.repeat(200), 128)].length, 128);
  assert.equal(cleanText(null, 5), '');
  assert.equal(cleanText(42, 5), '42');
});

test('N11: one channel per page; __rigPlugin can\'t be overwritten', () => {
  const g = { webkit: { messageHandlers: { rigPlugin: { postMessage: () => {} } } } };
  webkitChannel(g);
  assert.throws(() => webkitChannel(g), (e) => e.code === 'busy');
  const first = g.__rigPlugin;
  assert.throws(() => { g.__rigPlugin = { receive() {} }; }, TypeError);
  assert.throws(() => { delete g.__rigPlugin; }, TypeError);
  assert.equal(g.__rigPlugin, first);
  assert.throws(() => { g.__rigPlugin.receive = () => {}; }, TypeError);
});

// ---- review round 2 ----

async function stopped(host) {
  host.send({ t: 'stop', reason: 'user' });
  await host.next('bye');
}

/** Use up the SDK's burst, and queue `extra` more, so that what comes next waits in the queue. */
function fillBucket(rig, extra = 0) {
  for (let i = 0; i < LIMITS.sdkMessageBurst + extra; i++) rig.call('rig.info', {}, { timeoutMs: 0 }).catch(() => {});
}

test('R2-S2: a call that times out or is cancelled while queued is never sent', async () => {
  const { host, rig } = await started();
  fillBucket(rig, 20); // 20 calls ahead: about 220 ms of queue, longer than the 50 ms timeout
  const ctrl = new AbortController();
  const seen = [];
  rig.call('out.write', { out: 'o1', path: 'a.wav', b64: 'AAAA', append: true }, { timeoutMs: 50 })
    .catch((e) => seen.push(`write:${e.code}`));
  rig.call('convert', { src: 'h1', dst: 'o1:a.m4a', format: 'aac' }, { signal: ctrl.signal })
    .catch((e) => seen.push(`convert:${e.code}`));
  ctrl.abort();
  await tick(80);
  assert.deepEqual(seen.sort(), ['convert:cancelled', 'write:timeout']);
  assert.ok(rig.queued > 0, 'the calls ahead are still queued, so both were refused while queued');
  await tick(500); // the queue drains
  assert.deepEqual(host.sent.filter((m) => m.method === 'out.write' || m.method === 'convert'), []);
  await stopped(host);
});

test('R2-S2: the queue is bounded by count; past it a call is refused with busy', async () => {
  const { host, rig } = await started();
  fillBucket(rig);
  for (let i = 0; i < LIMITS.queueMessages; i++) rig.call('rig.info', {}, { timeoutMs: 0 }).catch(() => {});
  assert.equal(rig.queued, LIMITS.queueMessages);
  await assert.rejects(rig.call('rig.info'), (e) => e.code === 'busy');
  // answers still go out: a host call is answered even with the queue full
  rig.handle('importer.cancel', () => {});
  const r = await host.call('importer.cancel', {});
  assert.equal(r.ok, true);
  await stopped(host);
});

test('R2-S2: the queue is bounded by bytes (32 MiB)', async (t) => {
  const { host, rig } = await started();
  fillBucket(rig);
  const b64 = 'A'.repeat(1048576); // 768 KiB decoded, inside the 1 MiB chunk
  const codes = [];
  // all in one turn, so the queue can't drain meanwhile; and on one clock: on a busy Mac 40 MiB of JSON take long enough
  // for the bucket to fill again, and then nothing has to wait
  const at = Date.now();
  t.mock.method(Date, 'now', () => at);
  for (let i = 0; i < 40; i++) {
    rig.call('out.write', { out: 'o1', path: 'b.wav', b64, append: true }, { timeoutMs: 0 })
      .catch((e) => { codes[i] = e.code; });
  }
  t.mock.restoreAll();
  await tick(0);
  const first = codes.findIndex((c) => c === 'busy');
  // each message is 1 MiB of base64 plus about 100 bytes of JSON, so 31 fit in 32 MiB
  assert.ok(first >= 30 && first <= 31, `first refused write: ${first}`);
  assert.ok(codes.slice(first).every((c) => c === 'busy'));
  await stopped(host);
});

test('R2-S2: bytes leave the count once sent, so more than 32 MiB can go through over time', async () => {
  const { host, rig } = await started({ methods: { 'out.write': () => null } });
  const b64 = 'A'.repeat(1048576);
  for (let i = 0; i < 40; i++) {
    assert.equal(await rig.call('out.write', { out: 'o1', path: 'b.wav', b64, append: i > 0 }), null, `write ${i}`);
  }
  assert.equal(host.sent.filter((m) => m.method === 'out.write').length, 40);
  await stopped(host);
});

test('R2-N4: stop drops queued calls, statuses and logs; bye goes out and nothing follows it', async () => {
  const { host, rig } = await started();
  for (let i = 0; i < 200; i++) rig.status('ok', `s${i}`);
  assert.ok(rig.queued > 0);
  await stopped(host);
  assert.equal(rig.queued, 0);
  await tick(400);
  const bye = host.sent.findIndex((m) => m.t === 'bye');
  assert.equal(bye, host.sent.length - 1, 'bye is the last message');
  assert.ok(host.sent.filter((m) => m.t === 'status').length < 200, 'queued statuses were dropped');
});

test('R2-S1: a whole scan is capped at 2000 items in 40 pages, with keys unique across pages', async () => {
  const { host, rig } = await started();
  let plan = null;
  rig.handle('importer.scan', ({ cursor }) => plan(cursor ? Number(cursor) : 0));
  const page = (p, n, { next = true, key = (i) => `p${p}i${i}` } = {}) => ({
    items: Array.from({ length: n }, (_, i) => ({ key: key(i), name: `I ${i}`, out: 'samples', bytes: 1 })),
    ...(next ? { next: String(p + 1) } : {}),
  });
  const scan = async (pages) => {
    let cursor;
    for (let p = 0; p < pages; p++) {
      const r = await host.call('importer.scan', { roots: ['h1'], ...(cursor ? { cursor } : {}) });
      if (!r.ok) return { at: p, code: r.error.code };
      cursor = r.value.next;
      if (!cursor) return { at: p, code: 'done' };
    }
    return { at: pages, code: 'more' };
  };
  plan = (p) => page(p, 50, { next: p < 39 });
  assert.deepEqual(await scan(50), { at: 39, code: 'done' }, '40 pages of 50 = 2000 items is fine');
  plan = (p) => page(p, 1);
  assert.deepEqual(await scan(50), { at: 40, code: 'too-large' }, 'a 41st page is too-large');
  plan = (p) => page(p, 100);
  assert.deepEqual(await scan(50), { at: 20, code: 'too-large' }, 'item 2001 is too-large');
  plan = (p) => page(p, 10, { key: (i) => `k${i}` });
  assert.deepEqual(await scan(5), { at: 1, code: 'invalid' }, 'a key repeated on the next page is invalid');
  plan = (p) => (p === 0 ? page(p, 10) : { items: [], next: String(p + 1) });
  assert.deepEqual(await scan(5), { at: 1, code: 'invalid' }, 'an empty page with a next is invalid');
  plan = (p) => page(p, 10, { next: false });
  assert.deepEqual(await scan(5), { at: 0, code: 'done' }, 'a call without a cursor starts a new scan');
  clean(host);
});

test('R2-N2: cleanText removes invisible characters and long runs of combining marks', () => {
  const invisible = ['\ufeff', '\u200b', '\u2060', '\u2064', '\ufff9', '\ufffb', '\u{e0001}', '\u{e007f}', '\ud800',
    '\udfff'];
  for (const c of invisible) assert.equal(cleanText(`a${c}b`, 10), 'a b', JSON.stringify(c));
  assert.equal(cleanText('a\u200db', 10), 'a\u200db', 'ZWJ stays');
  assert.equal(cleanText(`e${'\u0301'.repeat(80)}`, 100), `e${'\u0301'.repeat(4)}`);
  assert.equal(cleanText('Cafe\u0301', 10), 'Cafe\u0301');
});

// ---- review round 3 ----

test('R3-N1: with a fake clock, the SDK sends at most 90 a second sustained after its burst of 180', () => {
  // The numbers are the spec's (api.md section 12), written here rather than read from LIMITS, so a change to LIMITS
  // can't move the bar with it.
  const BURST = 180;
  const RATE = 90;
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  try {
    const times = [];
    let deliver;
    const rig = createPlugin({ id: ID, version: '1.0.0', channel: {
      send: (text) => { if (JSON.parse(text).t === 'status') times.push(Date.now()); },
      onMessage: (fn) => { deliver = fn; },
    } });
    rig.start();
    deliver(JSON.stringify({ v: 1, t: 'welcome', api: '1.0', rig: '2.0.0', grants: {}, settings: {}, limits: {} }));
    for (let i = 0; i < 600; i++) rig.status('ok', `s${i}`);
    for (let t = 0; t < 3000; t += 5) mock.timers.tick(5);
    const within = (a, b) => times.filter((x) => x >= a && x < b).length;
    assert.ok(within(0, 1) <= BURST, `burst: ${within(0, 1)} at once`);
    // after the burst, every whole second carries at most RATE (+1 for a token on the boundary)
    for (const start of [1000, 1500, 2000]) {
      const n = within(start, start + 1000);
      assert.ok(n <= RATE + 1, `${n} messages in [${start}, ${start + 1000}) ms; the sustained limit is ${RATE}/s`);
      assert.ok(n >= RATE - 2, `${n} messages in [${start}, ${start + 1000}) ms; pacing stalled`);
    }
    assert.ok(within(0, 3000) <= BURST + 3 * RATE + 1);
  } finally {
    mock.timers.reset();
  }
});

test('stop: storage still works while stopping so onStop can tidy up; other calls answer stopped', async () => {
  const store = new Map();
  let release;
  const slow = new Promise((r) => { release = r; });
  const { host, rig } = await started({ methods: {
    'storage.set': async ({ key, value }) => { await slow; store.set(key, value); return null; },
    'storage.get': ({ key }) => (store.has(key) ? store.get(key) : null),
    'ui.notify': () => null,
  } });
  const before = rig.storage.set('early', 1); // in flight when stop arrives: not rejected
  const seen = {};
  rig.onStop(async () => {
    await assert.rejects(rig.call('ui.notify', { text: 'bye' }), (e) => e.code === 'stopped');
    await assert.rejects(rig.call('rig.info'), (e) => e.code === 'stopped');
    release();
    await rig.storage.set('last', { n: 2 });
    seen.last = await rig.storage.get('last');
    rig.log('info', 'tidied up');
  });
  host.send({ t: 'stop', reason: 'quit' });
  await host.next('bye');
  assert.equal(await before, null);
  assert.deepEqual(seen.last, { n: 2 });
  assert.deepEqual(Object.fromEntries(store), { early: 1, last: { n: 2 } });
  assert.ok(host.sent.some((m) => m.t === 'log' && m.text === 'tidied up'));
  assert.equal(host.sent.filter((m) => m.method === 'ui.notify').length, 0);
  await assert.rejects(rig.storage.get('last'), (e) => e.code === 'stopped', 'after bye, storage is closed too');
  clean(host);
});

test('stop: a storage call still unanswered when bye goes out answers stopped', async () => {
  const { host, rig } = await started({ methods: { 'storage.get': () => undefined } });
  const pending = rig.storage.get('k');
  host.send({ t: 'stop', reason: 'quit' });
  await host.next('bye');
  await assert.rejects(pending, (e) => e.code === 'stopped');
});

// ---- spec round: the host as built (PL2, PL3) ----

test('host: storage calls past 9 a second, burst 18, wait their turn in order, under Rig\'s 10/20 bucket', async () => {
  const { host, rig } = await started({ methods: { 'storage.get': ({ key }) => key } });
  const all = [];
  for (let i = 0; i < LIMITS.sdkStorageBurst + 3; i++) all.push(rig.storage.get(`k${i}`));
  const count = () => host.sent.filter((m) => m.method === 'storage.get').length;
  assert.equal(count(), LIMITS.sdkStorageBurst, 'the burst goes at once; the rest wait, unrefused');
  assert.deepEqual(await Promise.all(all), all.map((_, i) => `k${i}`));
  assert.deepEqual(host.sent.filter((m) => m.method === 'storage.get').map((m) => m.args.key),
    all.map((_, i) => `k${i}`), 'sent in call order');
  assert.ok(LIMITS.sdkStorageBurst < LIMITS.storageBurst && LIMITS.sdkStoragePerSecond < LIMITS.storagePerSecond);
  clean(host);
});

test('host: an onStop handler that saves more than 18 keys sees no errors (review of the spec round)', async () => {
  const store = new Map();
  const set = ({ key, value }) => { store.set(key, value); return null; };
  const { host, rig } = await started({ methods: { 'storage.set': set } });
  const errors = [];
  rig.onStop(async () => {
    const saves = [];
    for (let i = 0; i < 25; i++) saves.push(rig.storage.set(`k${i}`, i).catch((e) => errors.push(e.code)));
    await Promise.all(saves);
  });
  host.send({ t: 'stop', reason: 'quit' });
  await host.next('bye');
  assert.deepEqual(errors, []);
  assert.equal(store.size, 25);
  clean(host);
});

test('host: progress items carry only key, name, state, done and total (Rig refuses any other field)', async () => {
  const { host, rig } = await started();
  rig.progress({ state: 'importing', items: [{ key: 'k1', name: 'Felt', state: 'converting', done: 1, total: 3,
    extra: 'x', note: 60 }] });
  const sent = host.sent.find((m) => m.t === 'progress');
  assert.deepEqual(sent.items, [{ key: 'k1', name: 'Felt', state: 'converting', done: 1, total: 3 }]);
  rig.progress({ state: 'importing', items: [{ key: 'k2', state: 'waiting', why: 'queued' }] });
  rig.progress({ state: 'importing', items: [{ key: 'k1', state: 'done', done: 3, total: 3, ms: 12 }] });
  await tick(150);
  const merged = host.sent.filter((m) => m.t === 'progress').at(-1);
  assert.deepEqual(merged.items, [{ key: 'k2', state: 'waiting' }, { key: 'k1', state: 'done', done: 3, total: 3 }]);
  clean(host); // FakeHost validates against fromPlugin, where progressItem is closed
});
