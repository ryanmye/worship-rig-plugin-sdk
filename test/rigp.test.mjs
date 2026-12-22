// rigp: validate, pack, verify, and the CLI.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, rmSync, utimesSync, existsSync,
  cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validate, verify, pack, checkManifest, crc32, zipStored, main, netHostProblem, listFiles,
  caseClashes, rawPublicKey, signValue } from '../tools/rigp.mjs';
import { MANIFESTS } from './lib/fixtures.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const HELLO = join(ROOT, 'examples', 'hello-importer');
const RIGP = join(ROOT, 'tools', 'rigp.mjs');

const made = [];
function tmp() {
  const d = mkdtempSync(join(tmpdir(), 'rigp-test-'));
  made.push(d);
  return d;
}
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

function plugin(manifest, files = { 'main.js': 'export {};\n' }) {
  const dir = tmp();
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(join(dir, p, '..'), { recursive: true });
    writeFileSync(join(dir, p), body);
  }
  return dir;
}

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

test('the examples validate', () => {
  for (const t of [HELLO, join(ROOT, 'examples/manifests/library-import.json'),
    join(ROOT, 'examples/manifests/setflow.json')]) {
    const r = validate(t);
    assert.deepEqual(r.errors, [], t);
    assert.equal(r.ok, true);
  }
  assert.deepEqual(validate(HELLO).warnings, []);
  assert.match(validate(join(ROOT, 'examples/manifests/setflow.json')).warnings.join('\n'), /reserved/);
  assert.match(validate(join(ROOT, 'examples/manifests/setflow.json')).warnings.join('\n'), /draft/);
  assert.deepEqual(validate(join(ROOT, 'examples/manifests/setflow.json')).notes, ['a lone manifest: file checks skipped']);
});

const base = MANIFESTS.importer;
const CHECKS = [
  ['another major API', { api: '2.0' }, /not API 1\.x/],
  ['a newer minor API', { api: '1.6' }, /needs API 1\.6/],
  ['play on API 1.0', { kind: 'integration', minRig: '2.2.0', integration: {}, importer: undefined,
    permissions: { play: true } }, /needs "api": "1\.1"/],
  ['play below Rig 2.2', { api: '1.1', kind: 'integration', minRig: '2.1.0', integration: {}, importer: undefined,
    permissions: { play: true } }, /play needs Worship Rig 2\.2\.0/],
  ['setlist on API 1.0', { kind: 'integration', minRig: '2.2.0', integration: {}, importer: undefined,
    permissions: { setlist: true } }, /permissions\/setlist: needs "api": "1\.1"/],
  ['setlist below Rig 2.2', { api: '1.1', kind: 'integration', minRig: '2.1.0', integration: {}, importer: undefined,
    permissions: { setlist: true } }, /setlist needs Worship Rig 2\.2\.0/],
  ['duplicate setting keys', { settings: [{ key: 'a', type: 'bool', label: 'A' }, { key: 'a', type: 'text', label: 'B' }] },
    /used twice/],
  ['min above max', { settings: [{ key: 'n', type: 'number', label: 'N', min: 5, max: 1 }] }, /min is above max/],
  ['default below min', { settings: [{ key: 'n', type: 'number', label: 'N', min: 5, default: 1 }] }, /below min/],
  ['default above max', { settings: [{ key: 'n', type: 'number', label: 'N', max: 5, default: 9 }] }, /above max/],
  ['choice default not a choice', { settings: [{ key: 'c', type: 'choice', label: 'C', default: 'z',
    choices: [{ value: 'a', label: 'A' }] }] }, /not one of the choices/],
  ['duplicate choice values', { settings: [{ key: 'c', type: 'choice', label: 'C',
    choices: [{ value: 'a', label: 'A' }, { value: 'a', label: 'B' }] }] }, /value is used twice/],
  ['outputs not in write', { importer: { outputs: ['patches'] } }, /not in permissions\.write/],
];

for (const [name, over, re] of CHECKS) {
  test(`checkManifest: ${name}`, () => {
    assert.deepEqual(checkManifest(base).errors, []);
    assert.match(checkManifest({ ...base, ...over }).errors.join('\n'), re);
  });
}

test('checkManifest: $setting references must name a lan-host or text setting', () => {
  const m = MANIFESTS.integration;
  assert.deepEqual(checkManifest(m).errors, []);
  const net = (host) => ({ ...m, permissions: { ...m.permissions, net: [{ ...m.permissions.net[0], host }] } });
  assert.match(checkManifest(net('$setting:nope')).errors.join(), /no setting "nope"/);
  const typed = { ...net('$setting:flag'), settings: [...m.settings, { key: 'flag', type: 'bool', label: 'F' }] };
  assert.match(checkManifest(typed).errors.join(), /lan-host or text/);
  assert.deepEqual(checkManifest(net('192.168.1.9')).errors, []);
});

test('checkManifest: export names are unique', () => {
  const m = MANIFESTS.integration;
  const dup = { ...m, permissions: { ...m.permissions, exports: [{ name: 'a', label: 'A' }, { name: 'a', label: 'B' }] } };
  assert.match(checkManifest(dup).errors.join(), /name is used twice/);
});

test('checkManifest: third parties may say "for Worship Rig" but not claim the name or official status', () => {
  const m = { ...base, id: 'com.example.x' };
  assert.deepEqual(checkManifest({ ...m, name: 'Pad maker for Worship Rig' }).warnings, []);
  assert.equal(checkManifest({ ...m, name: 'Worship Rig Pads' }).warnings.length, 1);
  assert.equal(checkManifest({ ...m, description: 'The official pad maker' }).warnings.length, 1);
  assert.equal(checkManifest({ ...m, id: 'com.ryanmye.pads', name: 'Worship Rig Pads' }).warnings.length, 1); // reserved
});

test('validate: file checks', () => {
  const ok = plugin(base, { 'lib/main.js': 'export {};' });
  assert.deepEqual(validate(ok).errors, []);

  const noEntry = plugin(base, {});
  assert.match(validate(noEntry).errors.join(), /entry: lib\/main\.js is not a file/);

  const linked = plugin(base, { 'lib/main.js': 'export {};' });
  symlinkSync('/etc/hosts', join(linked, 'hosts'));
  assert.match(validate(linked).errors.join(), /hosts: symlinks are not allowed/);

  const content = plugin(MANIFESTS.content, { 'samples/felt/manifest.json': '{}', 'packs/main/pack.json': '{}' });
  assert.match(validate(content).errors.join(), /content\/pads\/0: pads is not a folder/);
  mkdirSync(join(content, 'pads'));
  assert.deepEqual(validate(content).errors, []);

  const bad = tmp();
  writeFileSync(join(bad, 'manifest.json'), '{ nope');
  assert.match(validate(bad).errors.join(), /not JSON/);
  assert.match(validate(tmp()).errors.join(), /no manifest\.json/);
  assert.match(validate(join(tmp(), 'missing')).errors.join(), /not found/);

  const schemaBad = plugin({ ...base, kind: 'plugin' });
  assert.match(validate(schemaBad).errors.join(), /\/kind: must be one of/);
});

// a throwaway key, trusted for these tests only (T); Rig's pinned keys are never used here
const TEST_KEY = generateKeyPairSync('ed25519').privateKey;
const T = { keys: { 'test-key': rawPublicKey(TEST_KEY) } };
const TRUST = ['--trust', `test-key=${rawPublicKey(TEST_KEY)}`];

function signatureFor(dir, files) {
  const map = {};
  for (const f of files) map[f] = sha(readFileSync(join(dir, f)));
  const { id, version } = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  return { alg: 'ed25519', keyId: 'test-key', files: map, sig: signValue(TEST_KEY, { id, version, files: map }) };
}

test('verify: SIGNATURE.json hashes must match the files exactly', () => {
  const dir = plugin(base, { 'lib/main.js': 'export {};' });
  assert.match(verify(dir, T).errors.join(), /no SIGNATURE\.json/);
  const write = (sig) => writeFileSync(join(dir, 'SIGNATURE.json'), JSON.stringify(sig));
  const good = signatureFor(dir, ['manifest.json', 'lib/main.js']);
  write(good);
  assert.deepEqual(verify(dir, T).errors, []);
  assert.equal(validate(dir, T).ok, true);

  writeFileSync(join(dir, 'lib/main.js'), 'export const changed = 1;');
  assert.match(verify(dir, T).errors.join(), /lib\/main\.js: hash does not match/);
  assert.match(validate(dir, T).errors.join(), /hash does not match/); // validate runs verify when signed
  writeFileSync(join(dir, 'lib/main.js'), 'export {};');

  writeFileSync(join(dir, 'extra.js'), '1');
  assert.match(verify(dir, T).errors.join(), /extra\.js: present but not listed/);
  rmSync(join(dir, 'extra.js'));
  // A signed plugin lists every file, dot files included (section 16; spec-round review): verify refuses a dot file
  // next to a valid SIGNATURE.json, though a 2.0 folder install would skip it.
  writeFileSync(join(dir, '.x.js'), '1');
  assert.match(verify(dir, T).errors.join(), /\.x\.js: a signed plugin may not hold dot files/);
  assert.equal(validate(dir, T).ok, false, 'validate runs verify when signed');
  rmSync(join(dir, '.x.js'));
  mkdirSync(join(dir, '.git'));
  writeFileSync(join(dir, '.git', 'HEAD'), 'ref');
  assert.match(verify(dir, T).errors.join(), /\.git: a signed plugin may not hold dot files/);
  rmSync(join(dir, '.git'), { recursive: true });
  assert.deepEqual(verify(dir, T).errors, []);

  write({ ...good, files: { ...good.files, 'gone.js': 'a'.repeat(64) } });
  assert.match(verify(dir, T).errors.join(), /gone\.js: listed but missing/);
  write({ ...good, files: { 'lib/main.js': good.files['lib/main.js'] } });
  assert.match(verify(dir, T).errors.join(), /manifest\.json is not listed/);
  write({ ...good, files: { ...good.files, '../x': 'a'.repeat(64) } });
  assert.match(verify(dir, T).errors.join(), /not a plain relative path/);
  write({ ...good, files: { ...good.files, 'lib/main.js': 'ABC' } });
  assert.match(verify(dir, T).errors.join(), /64 lowercase hex/);
  write({ ...good, files: { ...good.files, 'SIGNATURE.json': 'a'.repeat(64) } });
  assert.match(verify(dir, T).errors.join(), /must not list itself/);
  write({ ...good, alg: 'rsa', keyId: '', sig: 5 });
  assert.equal(verify(dir, T).errors.length, 3);
  write({ ...good, files: [] });
  assert.match(verify(dir, T).errors.join(), /files must be an object/);
  write([]);
  assert.match(verify(dir, T).errors.join(), /not an object/);
  writeFileSync(join(dir, 'SIGNATURE.json'), '{');
  assert.match(verify(dir, T).errors.join(), /not JSON/);
});

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  assert.equal(crc32(Buffer.alloc(0)), 0);
});

test('pack: a stored zip, identical bytes from identical files whatever their dates', () => {
  const dir = tmp();
  cpSync(HELLO, dir, { recursive: true });
  writeFileSync(join(dir, '.DS_Store'), 'junk');
  mkdirSync(join(dir, '.git'));
  writeFileSync(join(dir, '.git', 'HEAD'), 'ref');
  const dotted = pack(dir, join(tmp(), 'dotted.zip'));
  assert.equal(dotted.ok, true, 'a dot file does not stop pack');
  assert.match(dotted.warnings.join(), /\.DS_Store: dot files are skipped/);
  assert.deepEqual(dotted.files, ['main.js', 'manifest.json', 'rig-plugin.js'], 'dot files are left out of the zip');
  assert.equal(readFileSync(dotted.out).includes('.DS_Store'), false);
  assert.equal(readFileSync(dotted.out).includes('.git/'), false);
  rmSync(join(dir, '.DS_Store'));
  rmSync(join(dir, '.git'), { recursive: true });
  const out1 = join(tmp(), 'a.zip');
  const out2 = join(tmp(), 'b.zip');
  const r1 = pack(dir, out1);
  assert.equal(r1.ok, true, r1.errors.join());
  assert.deepEqual(r1.files, ['main.js', 'manifest.json', 'rig-plugin.js']);
  const later = new Date('2030-01-01T00:00:00Z');
  for (const f of r1.files) utimesSync(join(dir, f), later, later);
  const r2 = pack(dir, out2);
  assert.equal(r1.sha256, r2.sha256);
  assert.deepEqual(readFileSync(out1), readFileSync(out2));
  assert.equal(sha(readFileSync(out1)), r1.sha256);

  // The default name is <id>-<version>.zip in the current folder.
  const cwd = process.cwd();
  const here = tmp();
  process.chdir(here);
  try {
    const r3 = pack(dir);
    assert.ok(existsSync(join(here, 'com.example.hello-importer-1.0.0.zip')));
    assert.equal(r3.sha256, r1.sha256);
  } finally {
    process.chdir(cwd);
  }

  // A real unzip agrees (macOS and most Linux have one; skip quietly if not).
  const list = spawnSync('unzip', ['-Z1', out1], { encoding: 'utf8' });
  if (!list.error) {
    assert.equal(list.status, 0, list.stderr);
    assert.deepEqual(list.stdout.trim().split('\n'), ['main.js', 'manifest.json', 'rig-plugin.js']);
    const t = spawnSync('unzip', ['-tq', out1], { encoding: 'utf8' });
    assert.equal(t.status, 0, t.stdout + t.stderr);
    const body = spawnSync('unzip', ['-p', out1, 'manifest.json'], { encoding: 'utf8' });
    assert.equal(body.stdout, readFileSync(join(HELLO, 'manifest.json'), 'utf8'));
  }
  // The app unpacks with ditto (macOS only).
  if (existsSync('/usr/bin/ditto')) {
    const into = tmp();
    const d = spawnSync('/usr/bin/ditto', ['-x', '-k', out1, into], { encoding: 'utf8' });
    assert.equal(d.status, 0, d.stderr);
    for (const f of r1.files) assert.deepEqual(readFileSync(join(into, f)), readFileSync(join(HELLO, f)), f);
  }
});

test('pack refuses an invalid plugin or a lone manifest', () => {
  assert.equal(pack(plugin(base, {})).ok, false);
  assert.match(pack(join(ROOT, 'examples/manifests/setflow.json'), join(tmp(), 'x.zip')).errors.join(), /needs a folder/);
});

test('zipStored: fixed header fields', () => {
  const z = zipStored([{ name: 'a.txt', data: Buffer.from('hi') }]);
  assert.equal(z.readUInt32LE(0), 0x04034b50);
  assert.equal(z.readUInt16LE(8), 0); // stored
  assert.equal(z.readUInt16LE(12), 0x21); // 1980-01-01
  assert.equal(z.readUInt32LE(z.length - 22), 0x06054b50);
});

test('CLI: exit codes and output', () => {
  const lines = [];
  const io = { log: (s) => lines.push(s), error: (s) => lines.push(s) };
  assert.equal(main([], io), 2);
  assert.equal(main(['explode', HELLO], io), 2);
  assert.equal(main(['pack', HELLO, '-x'], io), 2);
  assert.equal(main(['validate', HELLO], io), 0);
  assert.match(lines.at(-1), /ok .*com\.example\.hello-importer 1\.0\.0/);
  assert.equal(main(['validate', plugin({ ...base, api: '9.0' })], io), 1);
  assert.equal(main(['verify', HELLO], io), 1);
  const out = join(tmp(), 'h.zip');
  assert.equal(main(['pack', HELLO, '-o', out], io), 0);
  assert.match(lines.at(-1), /3 files, sha256 [0-9a-f]{64}/);

  const dir = plugin(base, { 'lib/main.js': 'export {};' });
  writeFileSync(join(dir, 'SIGNATURE.json'), JSON.stringify(signatureFor(dir, ['manifest.json', 'lib/main.js'])));
  assert.equal(main(['verify', dir, ...TRUST], io), 0);
  assert.equal(main(['verify', dir], io), 1, 'not a pinned key');

  const r = spawnSync(process.execPath, [RIGP, 'validate', HELLO], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ok /m);
  const r2 = spawnSync(process.execPath, [RIGP], { encoding: 'utf8' });
  assert.equal(r2.status, 2);
});

test('S1: files named after Object.prototype members are not "listed" by accident', () => {
  for (const name of ['constructor', 'toString', '__proto__', 'valueOf', 'hasOwnProperty']) {
    const dir = plugin(base, { 'lib/main.js': 'export {};' });
    writeFileSync(join(dir, 'SIGNATURE.json'), JSON.stringify(signatureFor(dir, ['manifest.json', 'lib/main.js'])));
    writeFileSync(join(dir, name), 'alert(1)');
    assert.match(verify(dir, T).errors.join(), new RegExp(`${name}: present but not listed`), name);
    assert.equal(validate(dir, T).ok, false, name);
    assert.equal(pack(dir, join(tmp(), 'x.zip'), T).ok, false, `${name} must not be packed`);
    // in a subfolder too
    rmSync(join(dir, name));
    writeFileSync(join(dir, 'lib', name), 'alert(1)');
    assert.match(verify(dir, T).errors.join(), /present but not listed/, `lib/${name}`);
  }
  // and SIGNATURE.json not listing manifest.json, with a prototype key in its place
  const dir = plugin(base, { 'lib/main.js': 'export {};' });
  const sig = signatureFor(dir, ['lib/main.js']);
  const smuggled = JSON.stringify(sig).replace('{"lib', `{"__proto__":"${'a'.repeat(64)}","lib`);
  writeFileSync(join(dir, 'SIGNATURE.json'), smuggled);
  assert.match(verify(dir, T).errors.join(), /manifest\.json is not listed/);
});

test('N7: package file names follow the manifest path rule; case clashes and ~ are refused', () => {
  const bad = ['a\\b.js', 'tab\there.js', 'café.js', '~f', ' lead.js', 'trail.'];
  for (const name of bad) {
    const dir = plugin(base, { 'lib/main.js': 'export {};' });
    writeFileSync(join(dir, name), '1');
    assert.match(validate(dir, T).errors.join('\n'), /file names must be ASCII/, JSON.stringify(name));
  }
  const dir = plugin(base, { 'lib/main.js': 'export {};', 'lib/Main.js': 'export {};' });
  // a case-insensitive disk (APFS's default) can't hold both names, so this only runs on a case-sensitive one
  const { files } = listFiles(dir);
  if (files.includes('lib/main.js') && files.includes('lib/Main.js')) {
    assert.match(validate(dir, T).errors.join(), /only in case/);
  }
  const mac = plugin(base, { 'lib/main.js': 'export {};', '__MACOSX/x': '1' });
  assert.match(validate(mac).errors.join(), /__MACOSX: __MACOSX is not allowed/);
});

test('N10: a literal net host must suit its scope; loopback never', () => {
  const cases = [
    ['192.168.1.20', 'lan', null], ['10.0.0.5', 'lan', null], ['172.16.0.1', 'lan', null],
    ['169.254.3.4', 'lan', null], ['fd00::1', 'lan', null], ['fe80::1', 'lan', null], ['setflow.local', 'lan', null],
    ['8.8.8.8', 'internet', null], ['api.example.com', 'internet', null],
    ['localhost', 'lan', /loopback/], ['app.localhost', 'lan', /loopback/], ['127.0.0.1', 'lan', /loopback/],
    ['127.9.9.9', 'internet', /loopback/], ['0.0.0.0', 'lan', /unspecified/], ['::1', 'lan', /loopback/],
    ['::', 'lan', /unspecified/], ['::ffff:127.0.0.1', 'lan', /IPv4 form/],
    ['8.8.8.8', 'lan', /must be private/], ['172.32.0.1', 'lan', /must be private/], ['2001:db8::1', 'lan', /ULA/],
    ['192.168.1.1', 'internet', /scope lan/], ['fd00::1', 'internet', /scope lan/],
    ['1.2.3', 'lan', /four decimal/], ['a..b', 'lan', /not a host name/],
    // review R2-N3: loopback written out, inet_aton forms, broadcast, multicast, reserved, CGNAT
    ['0:0:0:0:0:0:0:1', 'internet', /never allowed/], ['0000::1', 'internet', /never allowed/],
    ['::7f00:1', 'internet', /never allowed/], ['0x7f000001', 'internet', /four decimal/],
    ['0x7f.0.0.1', 'internet', /four decimal/], ['0177.0.0.1', 'internet', /four decimal/],
    ['127.1', 'internet', /four decimal/], ['2130706433', 'internet', /four decimal/],
    ['255.255.255.255', 'internet', /broadcast/], ['224.0.0.1', 'internet', /multicast/],
    ['240.0.0.1', 'internet', /reserved/], ['100.64.0.1', 'internet', /CGNAT/], ['100.127.255.1', 'lan', /CGNAT/],
    ['ff02::1', 'lan', /multicast/], ['FF05::2', 'internet', /multicast/],
    ['100.63.0.1', 'internet', null], ['100.128.0.1', 'internet', null], ['cafe', 'lan', null],
    ['2001:4860::8888', 'internet', null],
  ];
  for (const [host, scope, re] of cases) {
    const why = netHostProblem(host, scope);
    if (re) assert.match(String(why), re, `${host} ${scope}`);
    else assert.equal(why, null, `${host} ${scope}`);
  }
  const m = MANIFESTS.integration;
  const net = [{ proto: 'ws', host: '127.0.0.1', port: 8438, scope: 'lan' }];
  const lit = { ...m, permissions: { ...m.permissions, net } };
  assert.match(checkManifest(lit).errors.join(), /never allowed/);
});

test('N9: only grantable actions validate; Mac-only and editing names are refused', () => {
  const m = MANIFESTS.integration;
  const withActions = (actions) => ({ ...m, permissions: { ...m.permissions, actions } });
  for (const name of ['importJSON', 'setMidiLearn', 'trashUserSamples', 'deletableSamples', 'addSong', 'deleteSong',
    'setChart', 'scenes.save', 'scenes.remove', 'scenes.adjust', 'scenes.take', 'addFromBank', 'keepTrial',
    'tryBankSong', 'backFromTrial', 'record', 'restartAudio', 'revert', 'reload', 'update']) {
    const dir = plugin(withActions([name]));
    assert.equal(validate(dir, T).ok, false, name);
  }
  assert.equal(validate(plugin(withActions(['cueSong', 'scenes.go', 'panic', 'transposeBy']))).ok, true);
});

test('N4, N13: reserved-id and integration minRig warnings', () => {
  assert.match(checkManifest({ ...base, id: 'com.ryanmye.x' }).warnings.join(), /from Rig 2\.1 it installs only/);
  const m = MANIFESTS.integration;
  assert.match(checkManifest({ ...m, minRig: '2.0.5' }).warnings.join(), /below 2\.1\.0/);
  assert.doesNotMatch(checkManifest(m).warnings.join(), /below 2\.1\.0/);
});

test('S4: all settings defaults together must fit the 16 KiB settings cap', () => {
  const settings = Array.from({ length: 20 }, (_, i) => ({ key: `t${i}`, type: 'text', label: 'T',
    default: 'x'.repeat(1000) }));
  assert.match(checkManifest({ ...base, settings }).errors.join(), /16384/);
  assert.deepEqual(checkManifest({ ...base, settings: settings.slice(0, 10) }).errors, []);
});

test('N2: zip entries are mode 0644 regular files', () => {
  const z = zipStored([{ name: 'a.txt', data: Buffer.from('hi') }, { name: 'b/c.txt', data: Buffer.from('yo') }]);
  const eocd = z.length - 22;
  let at = z.readUInt32LE(eocd + 16);
  for (let i = 0; i < 2; i++) {
    assert.equal(z.readUInt32LE(at), 0x02014b50);
    assert.equal(z.readUInt32LE(at + 38) >>> 16, 0o100644);
    at += 46 + z.readUInt16LE(at + 28);
  }
});

test('N7: names that differ only in case are found, whatever the disk', () => {
  assert.deepEqual(caseClashes(['lib', 'lib/main.js', 'lib/Main.js', 'Lib', 'manifest.json']), [
    'lib/Main.js: differs from lib/main.js only in case',
    'Lib: differs from lib only in case',
  ]);
  assert.deepEqual(caseClashes(['a.js', 'b.js', 'a.json']), []);
});

test('R2-N4: listFiles reports case clashes from a case-sensitive disk (an injected readdir)', () => {
  const tree = { '/p': ['manifest.json', 'lib', 'Lib'], '/p/lib': ['main.js', 'Main.js'], '/p/Lib': ['x.js'] };
  const fs = {
    readdirSync: (d) => [...tree[d]],
    lstatSync: (f) => ({
      isSymbolicLink: () => false, isDirectory: () => Object.hasOwn(tree, f), isFile: () => !Object.hasOwn(tree, f),
    }),
  };
  const { files, bad } = listFiles('/p', fs);
  assert.deepEqual(files, ['Lib/x.js', 'lib/Main.js', 'lib/main.js', 'manifest.json']);
  assert.deepEqual(bad, ['lib: differs from Lib only in case', 'lib/main.js: differs from lib/Main.js only in case']);
});

test('R2-N7: with SIGNATURE.json present, a bad file name is reported once', () => {
  const dir = plugin(MANIFESTS.importer);
  writeFileSync(join(dir, 'a\\b.js'), '');
  writeFileSync(join(dir, 'SIGNATURE.json'), JSON.stringify({ alg: 'ed25519', keyId: 'k', sig: '', files: {} }));
  const errs = validate(dir, T).errors.filter((e) => e.includes('a\\\\b.js'));
  assert.equal(errs.length, 1, errs.join('\n'));
});
