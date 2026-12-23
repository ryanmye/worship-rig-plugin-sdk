// Signing (spec section 16), the catalogue (section 19), keygen and the test vectors. Every key here is a throwaway
// made in the test (or the public test-vector key); no test reads a real signing key.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, rmSync, statSync, existsSync,
  cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, createHash, createPrivateKey } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { canonicalJSON, sign, verify, verifyZip, pack, readZip, zipStored, crc32, rawPublicKey, signValue,
  signatureProblem, catalogueAdd, catalogueRevoke, catalogueSign, catalogueErrors, compareSemver, keygen, main,
  summarizePermissions, PINNED_KEYS } from '../tools/rigp.mjs';
import { buildVectors, vectorFiles, VECTORS_DIR, VECTOR_KEYS } from './lib/vectors.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const RIGP = join(ROOT, 'tools', 'rigp.mjs');
const made = [];
function tmp() {
  const d = mkdtempSync(join(tmpdir(), 'rigp-sign-'));
  made.push(d);
  return d;
}
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

function newKey(keyId) {
  const { privateKey } = generateKeyPairSync('ed25519');
  const dir = tmp();
  const pem = join(dir, 'private.pem');
  writeFileSync(pem, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  return { keyId, key: privateKey, pem, pub: rawPublicKey(privateKey) };
}
const A = newKey('test-a');
const B = newKey('test-b');
const KEYS = { keys: { [A.keyId]: A.pub, [B.keyId]: B.pub } };
const TRUST = ['--trust', `${A.keyId}=${A.pub}`, '--trust', `${B.keyId}=${B.pub}`];

const MANIFEST = {
  api: '1.0', id: 'com.example.signed', name: 'Signed', version: '1.2.0', author: 'Example', kind: 'importer',
  minRig: '2.1.0', entry: 'main.js', license: 'MIT', permissions: { write: ['pads'] }, importer: { outputs: ['pads'] },
};
function plugin(manifest = MANIFEST) {
  const dir = join(tmp(), 'plugin');
  mkdirSync(join(dir, 'lib'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  writeFileSync(join(dir, 'main.js'), "import './lib/x.js';\n");
  writeFileSync(join(dir, 'lib', 'x.js'), 'export {};\n');
  return dir;
}
const signA = (dir) => sign(dir, { key: A.pem, keyId: A.keyId, ...KEYS });

test('canonical JSON: sorted keys at every level, no whitespace, integers only', () => {
  assert.equal(canonicalJSON({ b: 1, a: [3, { d: null, c: true }] }), '{"a":[3,{"c":true,"d":null}],"b":1}');
  assert.equal(canonicalJSON({ y: [], x: {} }), '{"x":{},"y":[]}');
  assert.equal(canonicalJSON('a/b "c" é\n\u0001'), '"a/b \\"c\\" é\\n\\u0001"');
  assert.equal(canonicalJSON({ Z: 1, a: 2, _: 3 }), '{"Z":1,"_":3,"a":2}');
  assert.equal(canonicalJSON(JSON.parse('{"__proto__": 1, "a": 2}')), '{"__proto__":1,"a":2}');
  for (const bad of [1.5, NaN, Infinity, 2 ** 53, undefined, () => 1, new Date(0), 10n]) {
    assert.throws(() => canonicalJSON({ v: bad }), String(bad));
  }
});

test('sign → verify round trip, by API and CLI; pack keeps SIGNATURE.json at the root', () => {
  const dir = plugin();
  const r = signA(dir);
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
  assert.equal(r.files, 3);
  const doc = JSON.parse(readFileSync(join(dir, 'SIGNATURE.json'), 'utf8'));
  assert.deepEqual(Object.keys(doc), ['alg', 'keyId', 'files', 'sig']);
  assert.deepEqual(Object.keys(doc.files), ['lib/x.js', 'main.js', 'manifest.json']);
  assert.equal(doc.files['main.js'], createHash('sha256').update(readFileSync(join(dir, 'main.js'))).digest('hex'));
  assert.equal(signatureProblem({ id: MANIFEST.id, version: MANIFEST.version, files: doc.files }, A.keyId, doc.sig,
    KEYS.keys), null);
  assert.deepEqual(verify(dir, KEYS).errors, []);
  assert.match(verify(dir).errors.join(), /not a pinned key/, 'the default trusts only the pinned keys');

  const out = join(tmp(), 'p.zip');
  const p = pack(dir, out, KEYS);
  assert.equal(p.ok, true, p.errors.join());
  assert.equal(p.signed, true);
  assert.equal(p.size, readFileSync(out).length);
  assert.deepEqual(readZip(readFileSync(out)).map((e) => e.name), ['SIGNATURE.json', 'lib/x.js', 'main.js',
    'manifest.json']);
  const z = verifyZip(readFileSync(out), KEYS);
  assert.deepEqual(z.errors, []);
  assert.equal(z.manifest.id, MANIFEST.id);
  assert.equal(pack(dir, join(tmp(), 'q.zip')).ok, false, 'pack verifies against the trusted keys');

  // the CLI, with a PEM file
  const dir2 = plugin();
  const lines = [];
  const io = { log: (s) => lines.push(s), error: (s) => lines.push(s) };
  assert.equal(main(['sign', dir2, '--key', B.pem, '--key-id', B.keyId, ...TRUST], io), 0, lines.join('\n'));
  assert.match(lines.at(-1), /signed com\.example\.signed 1\.2\.0 with test-b: 3 files/);
  assert.equal(main(['verify', dir2, ...TRUST], io), 0);
  assert.equal(main(['verify', dir2], io), 1);
  assert.equal(main(['pack', dir2, '-o', join(tmp(), 'c.zip'), ...TRUST], io), 0);
  assert.match(lines.at(-1), /4 files, sha256 [0-9a-f]{64}, size \d+, signed/);
  assert.equal(main(['verify', join(tmp(), 'missing.zip')], io), 1);
  assert.equal(main(['sign', dir2], io), 2, '--key is required');
  assert.equal(main(['sign', dir2, '--key', B.pem, '--bogus'], io), 2);
  // a spawned rigp, as Ryan runs it
  const r3 = spawnSync(process.execPath, [RIGP, 'verify', dir2, ...TRUST], { encoding: 'utf8' });
  assert.equal(r3.status, 0, r3.stderr);
  // re-signing replaces SIGNATURE.json
  writeFileSync(join(dir2, 'main.js'), '// changed\n');
  assert.equal(main(['verify', dir2, ...TRUST], io), 1);
  assert.equal(main(['sign', dir2, '--key', B.pem, '--key-id', B.keyId, ...TRUST], io), 0);
  assert.equal(main(['verify', dir2, ...TRUST], io), 0);
});

test('tamper: a changed file, an added file, a dot file, a symlink, a wrong key, another id or version', () => {
  const fresh = () => {
    const d = plugin();
    assert.equal(signA(d).ok, true);
    return d;
  };
  let d = fresh();
  writeFileSync(join(d, 'lib', 'x.js'), 'export const evil = 1;\n');
  assert.match(verify(d, KEYS).errors.join(), /lib\/x\.js: hash does not match/);

  d = fresh();
  writeFileSync(join(d, 'extra.js'), '1');
  assert.match(verify(d, KEYS).errors.join(), /extra\.js: present but not listed/);

  d = fresh();
  writeFileSync(join(d, '.hidden.js'), '1');
  assert.match(verify(d, KEYS).errors.join(), /\.hidden\.js: a signed plugin may not hold dot files/);

  d = fresh();
  symlinkSync('/etc/hosts', join(d, 'lib', 'link.js'));
  assert.match(verify(d, KEYS).errors.join(), /lib\/link\.js: symlinks are not allowed/);

  // signed by B but claiming A: the signature check fails
  d = fresh();
  const doc = JSON.parse(readFileSync(join(d, 'SIGNATURE.json'), 'utf8'));
  const payload = { id: MANIFEST.id, version: MANIFEST.version, files: doc.files };
  writeFileSync(join(d, 'SIGNATURE.json'), JSON.stringify({ ...doc, sig: signValue(B.key, payload) }));
  assert.match(verify(d, KEYS).errors.join(), /signature does not match \(test-a did not sign this\)/);
  // an unknown key id
  writeFileSync(join(d, 'SIGNATURE.json'), JSON.stringify({ ...doc, keyId: 'rig-1999-z' }));
  assert.match(verify(d, KEYS).errors.join(), /keyId "rig-1999-z" is not a pinned key/);
  // a truncated or non-canonical base64 sig
  writeFileSync(join(d, 'SIGNATURE.json'), JSON.stringify({ ...doc, sig: doc.sig.slice(4) }));
  assert.match(verify(d, KEYS).errors.join(), /64 bytes, in base64/);
  // the same files signed for another version: rewriting the manifest changes its hash, and re-listing it breaks sig
  writeFileSync(join(d, 'SIGNATURE.json'), JSON.stringify({ ...doc,
    sig: signValue(A.key, { ...payload, version: '9.9.9' }) }));
  assert.match(verify(d, KEYS).errors.join(), /signature does not match/);
  writeFileSync(join(d, 'SIGNATURE.json'), JSON.stringify({ ...doc,
    sig: signValue(A.key, { ...payload, id: 'com.example.other' }) }));
  assert.match(verify(d, KEYS).errors.join(), /signature does not match/);
  writeFileSync(join(d, 'SIGNATURE.json'), JSON.stringify(doc));
  assert.deepEqual(verify(d, KEYS).errors, []);
});

test('sign refuses: dot files, symlinks, odd names, a key not matching its id, unknown ids, keys in the folder', () => {
  let d = plugin();
  writeFileSync(join(d, '.DS_Store'), 'x');
  assert.match(signA(d).errors.join(), /\.DS_Store: a dot file can't be signed/);
  assert.equal(existsSync(join(d, 'SIGNATURE.json')), false);

  d = plugin();
  symlinkSync('main.js', join(d, 'alias.js'));
  assert.match(signA(d).errors.join(), /alias\.js: symlinks are not allowed/);

  d = plugin();
  writeFileSync(join(d, 'a\\b.js'), '');
  assert.equal(signA(d).ok, false);
  d = plugin();
  mkdirSync(join(d, '__MACOSX'));
  assert.match(signA(d).errors.join(), /__MACOSX/);

  d = plugin();
  // B's key named as A
  assert.match(sign(d, { key: B.pem, keyId: A.keyId, ...KEYS }).errors.join(), /this key is not test-a/);
  // a throwaway key against the real pinned ids (and the default key id)
  assert.match(sign(d, { key: A.pem }).errors.join(), /this key is not rig-2026-a/);
  assert.match(sign(d, { key: A.pem, keyId: 'rig-2026-b' }).errors.join(), /this key is not rig-2026-b/);
  assert.match(sign(d, { key: A.pem, keyId: 'nope', ...KEYS }).errors.join(), /"nope" is not a pinned key/);
  // not an Ed25519 key, not a key at all
  const rsa = join(tmp(), 'rsa.pem');
  writeFileSync(rsa, generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({ format: 'pem',
    type: 'pkcs8' }));
  assert.match(sign(d, { key: rsa, keyId: A.keyId, ...KEYS }).errors.join(), /not an Ed25519 key/);
  assert.match(sign(d, { key: join(d, 'main.js'), keyId: A.keyId, ...KEYS }).errors.join(), /inside the plugin/);
  const junk = join(tmp(), 'junk.pem');
  writeFileSync(junk, 'hello');
  assert.match(sign(d, { key: junk, keyId: A.keyId, ...KEYS }).errors.join(), /not a private key file/);
  // a private key shipped inside the plugin
  writeFileSync(join(d, 'lib', 'key.txt'), readFileSync(A.pem));
  assert.match(signA(d).errors.join(), /lib\/key\.txt: holds a private key/);
  rmSync(join(d, 'lib', 'key.txt'));
  // an invalid manifest is not signed
  d = plugin({ ...MANIFEST, kind: 'nope' });
  assert.equal(signA(d).ok, false);
  // a loose key file mode is a warning
  const loose = join(tmp(), 'loose.pem');
  writeFileSync(loose, readFileSync(A.pem), { mode: 0o644 });
  d = plugin();
  const r = sign(d, { key: loose, keyId: A.keyId, ...KEYS });
  assert.equal(r.ok, true);
  assert.match(r.warnings.join(), /chmod 600/);
});

test('zips: deflated entries read; a tampered, renamed or dotted zip fails', () => {
  const d = plugin();
  signA(d);
  const out = join(tmp(), 'z.zip');
  pack(d, out, KEYS);
  const good = readFileSync(out);
  // flip one byte of main.js's data (stored, so it is in the clear)
  const i = good.indexOf(Buffer.from("import './lib/x.js'"));
  const bad = Buffer.from(good);
  bad[i] ^= 1;
  assert.match(verifyZip(bad, KEYS).errors.join(), /CRC does not match/);
  // a well-formed zip with changed content: hash mismatch
  const entries = readZip(good).map((e) => (e.name === 'main.js' ? { ...e, data: Buffer.from('evil()') } : e));
  assert.match(verifyZip(zipStored(entries), KEYS).errors.join(), /main\.js: hash does not match/);
  const dotted = [...readZip(good), { name: '.DS_Store', data: Buffer.from('x') }];
  assert.match(verifyZip(zipStored(dotted), KEYS).errors.join(), /may not hold dot files/);
  const nested = readZip(good).map((e) => ({ ...e, name: `plugin/${e.name}` }));
  assert.match(verifyZip(zipStored(nested), KEYS).errors.join(), /no SIGNATURE\.json/);
  assert.match(verifyZip(Buffer.from('not a zip at all, just some text'), KEYS).errors.join(), /not a plugin zip/);
  // the same files, deflated (as Finder or zip(1) would write them)
  const deflated = deflatedZip(readZip(good));
  assert.deepEqual(verifyZip(deflated, KEYS).errors, []);
});

/** A zip with every entry deflated, for readZip. */
function deflatedZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const n = Buffer.from(name);
    const c = deflateRawSync(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8);
    h.writeUInt32LE(crc32(data), 14); h.writeUInt32LE(c.length, 18); h.writeUInt32LE(data.length, 22);
    h.writeUInt16LE(n.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(crc32(data), 16); cd.writeUInt32LE(c.length, 20); cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(n.length, 28); cd.writeUInt32LE(offset, 42);
    locals.push(h, n, c);
    centrals.push(cd, n);
    offset += 30 + n.length + c.length;
  }
  const size = centrals.reduce((a, b) => a + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(size, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

function releaseZip(manifest = MANIFEST) {
  const d = plugin(manifest);
  assert.equal(signA(d).ok, true);
  const out = join(tmp(), `${manifest.id}-${manifest.version}.zip`);
  assert.equal(pack(d, out, KEYS).ok, true);
  return out;
}
const URL_OF = (m) => `https://github.com/example/plugin/releases/download/v${m.version}/${m.id}-${m.version}.zip`;

test('catalogue: add, update, revoke, seq goes up, verify', () => {
  const index = join(tmp(), 'site', 'plugins', 'index.json');
  const opts = { key: A.pem, keyId: A.keyId, ...KEYS };
  const zip = releaseZip();
  let r = catalogueAdd(index, { ...opts, zip, url: URL_OF(MANIFEST) });
  assert.deepEqual(r.errors, []);
  let cat = JSON.parse(readFileSync(index, 'utf8'));
  assert.deepEqual(Object.keys(cat), ['seq', 'generated', 'keyId', 'plugins', 'revoked', 'sig']);
  assert.equal(cat.seq, 1);
  assert.equal(cat.keyId, 'test-a');
  assert.match(cat.generated, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  const e = cat.plugins[0];
  assert.deepEqual(Object.keys(e), ['id', 'name', 'version', 'minRig', 'description', 'kind', 'zip',
    'permissionsSummary']);
  assert.deepEqual(e.zip, { url: URL_OF(MANIFEST), sha256: createHash('sha256').update(readFileSync(zip))
    .digest('hex'), size: readFileSync(zip).length });
  assert.equal(e.description, '');
  assert.deepEqual(e.permissionsSummary, ['Adds pads to your library']);
  assert.deepEqual(catalogueErrors(cat, KEYS), []);
  assert.match(catalogueErrors(cat).join(), /not a pinned key/);

  // the same zip again: refreshed, seq 2
  assert.equal(catalogueAdd(index, { ...opts, zip, url: URL_OF(MANIFEST), summary: ['Custom line'] }).ok, true);
  cat = JSON.parse(readFileSync(index, 'utf8'));
  assert.equal(cat.seq, 2);
  assert.deepEqual(cat.plugins[0].permissionsSummary, ['Custom line']);
  // a second plugin, no summary; plugins stay sorted by id
  const m2 = { ...MANIFEST, id: 'com.example.alpha', description: 'First by id' };
  assert.equal(catalogueAdd(index, { ...opts, zip: releaseZip(m2), url: URL_OF(m2), summary: null }).ok, true);
  cat = JSON.parse(readFileSync(index, 'utf8'));
  assert.deepEqual(cat.plugins.map((x) => x.id), ['com.example.alpha', 'com.example.signed']);
  assert.equal('permissionsSummary' in cat.plugins[0], false);
  assert.equal(cat.seq, 3);
  // a newer version replaces the entry; signed with the other trusted key this time
  const m3 = { ...MANIFEST, version: '1.3.0' };
  r = catalogueAdd(index, { ...opts, key: B.pem, keyId: B.keyId, zip: releaseZip(m3), url: URL_OF(m3) });
  assert.deepEqual(r.notes, ['com.example.signed: 1.2.0 → 1.3.0']);
  cat = JSON.parse(readFileSync(index, 'utf8'));
  assert.equal(cat.plugins[1].version, '1.3.0');
  assert.equal(cat.keyId, 'test-b');
  assert.equal(cat.seq, 4);
  // refused: a downgrade, the same version with other bytes, a URL that isn't the zip's name, an unsigned zip
  assert.match(catalogueAdd(index, { ...opts, zip, url: URL_OF(MANIFEST) }).errors.join(), /newer than 1\.2\.0/);
  const other = releaseZip({ ...m3, description: 'other bytes' });
  assert.match(catalogueAdd(index, { ...opts, zip: other, url: URL_OF(m3) }).errors.join(), /other bytes/);
  assert.match(catalogueAdd(index, { ...opts, zip, url: 'https://example.com/x.zip' }).errors.join(),
    /must end in \/com\.example\.signed-1\.2\.0\.zip/);
  assert.match(catalogueAdd(index, { ...opts, zip, url: `http://e.com/${MANIFEST.id}-1.2.0.zip` }).errors.join(),
    /https/);
  const unsigned = join(tmp(), 'u.zip');
  pack(plugin(), unsigned);
  assert.match(catalogueAdd(index, { ...opts, zip: unsigned, url: URL_OF(MANIFEST) }).errors.join(),
    /no SIGNATURE\.json/);
  assert.equal(JSON.parse(readFileSync(index, 'utf8')).seq, 4, 'refusals write nothing');

  // revoke 1.3.0: listed, so the entry goes; adding 1.3.0 again is refused; 1.4.0 lists it again
  r = catalogueRevoke(index, { ...opts, id: MANIFEST.id, versions: ['1.3.0', '1.0.0'] });
  assert.equal(r.ok, true, r.errors.join());
  assert.match(r.notes.join(), /no longer listed/);
  cat = JSON.parse(readFileSync(index, 'utf8'));
  assert.equal(cat.seq, 5);
  assert.deepEqual(cat.revoked, [{ id: MANIFEST.id, versions: ['1.0.0', '1.3.0'] }]);
  assert.deepEqual(cat.plugins.map((x) => x.id), ['com.example.alpha']);
  assert.match(catalogueAdd(index, { ...opts, zip: releaseZip(m3), url: URL_OF(m3) }).errors.join(), /is revoked/);
  const m4 = { ...MANIFEST, version: '1.4.0' };
  assert.equal(catalogueAdd(index, { ...opts, zip: releaseZip(m4), url: URL_OF(m4) }).ok, true);
  assert.equal(catalogueRevoke(index, { ...opts, id: 'Bad Id', versions: ['1.0.0'] }).ok, false);
  assert.equal(catalogueRevoke(index, { ...opts, id: MANIFEST.id, versions: ['x'] }).ok, false);
  // sign: seq + 1, nothing else
  const before = JSON.parse(readFileSync(index, 'utf8'));
  assert.equal(catalogueSign(index, { ...opts, now: new Date('2030-01-01T00:00:00Z') }).ok, true);
  const after = JSON.parse(readFileSync(index, 'utf8'));
  assert.equal(after.seq, before.seq + 1);
  assert.equal(after.generated, '2030-01-01T00:00:00.000Z');
  assert.deepEqual(after.plugins, before.plugins);
  assert.deepEqual(after.revoked, before.revoked);
  // a key that doesn't match its id signs nothing
  assert.match(catalogueSign(index, { ...opts, key: B.pem, keyId: A.keyId }).errors.join(), /this key is not test-a/);
});

test('catalogue: a zip over 72 MiB goes in large, for Rig 2.8 and later, beside a smaller release', () => {
  const index = join(tmp(), 'index.json');
  const opts = { key: A.pem, keyId: A.keyId, ...KEYS };
  const read = () => JSON.parse(readFileSync(index, 'utf8'));
  const id = 'org.example.moods';
  /** A signed zip of `mib` MiB of sounds. */
  const make = (version, minRig, mib) => {
    const sounds = [{ id: 'rain', file: 'sounds/rain.wav', label: 'Rain', credit: 'x' },
      { id: 'sea', file: 'sounds/sea.wav', label: 'Sea', credit: 'x' }];
    const m = { api: minRig === '2.8.0' ? '1.6' : '1.2', id, name: 'Moods', version, minRig, author: 'x', kind: 'integration',
      entry: 'main.js', license: 'MIT', permissions: { sounds: true }, integration: {}, sounds };
    const d = plugin(m);
    mkdirSync(join(d, 'sounds'), { recursive: true });
    for (const s of sounds) {
      const b = Buffer.alloc((mib << 20) / 2);
      for (let i = 0, x = 1; i + 4 <= b.length; i += 4) b.writeUInt32LE(x = (x * 1664525 + 1013904223) >>> 0, i); // no zip makes it smaller
      b.write('RIFF1234WAVE', 0, 'latin1');
      writeFileSync(join(d, s.file), b);
    }
    assert.deepEqual(signA(d).errors, []);
    const out = join(tmp(), `${id}-${version}.zip`);
    assert.equal(pack(d, out, KEYS).ok, true);
    return { m, zip: out };
  };
  const add = ({ m, zip }) => catalogueAdd(index, { ...opts, zip, url: URL_OF(m) });
  const big = make('2.0.0', '2.8.0', 80);
  assert.match(add(big).errors.join(), /needs a release of org\.example\.moods of at most 72 MiB beside it/);
  assert.match(add(make('1.9.0', '2.7.0', 80)).errors.join(), /a larger one needs "minRig": "2\.8\.0" \(it says 2\.7\.0\)/);
  assert.equal(existsSync(index), false);
  assert.deepEqual(add(make('1.0.0', '2.3.0', 1)).errors, []);
  assert.deepEqual(add(make('1.2.0', '2.5.0', 1)).errors, []);
  assert.deepEqual(add(big).errors, []);
  let e = read().plugins[0];
  assert.deepEqual([e.version, e.newer.map((x) => x.version), e.large.map((x) => x.version)], ['1.0.0', ['1.2.0'], ['2.0.0']]);
  if (process.env.KEEP_CATALOGUE) writeFileSync(process.env.KEEP_CATALOGUE, readFileSync(index));
  assert.ok(e.large[0].zip.size > 72 << 20);
  assert.deepEqual(catalogueErrors(read(), KEYS), []);
  // the wrong list, or a Rig that doesn't read it
  for (const [change, why] of [[(x) => { x.newer.push(x.large.pop()); }, /newer\[1\]\.zip\.size: over 72 MiB/],
    [(x) => { x.large[0].minRig = '2.7.0'; }, /only Worship Rig 2\.8\.0 and later read `large`/],
    [(x) => { x.large[0].zip.size = 161 << 20; }, /large\[0\]\.zip\.size: over 160 MiB/],
    [(x) => { x.large[0].version = '1.1.0'; }, /must be above/]]) {
    const cat = read();
    change(cat.plugins[0]);
    assert.match(catalogueErrors(cat, KEYS).join(), why);
  }
  // a smaller one for the same Rig takes its place; without the small ones it can't stay
  assert.deepEqual(add(make('2.1.0', '2.8.0', 1)).errors, []);
  e = read().plugins[0];
  assert.deepEqual([e.newer.map((x) => x.version), 'large' in e], [['1.2.0', '2.1.0'], false]);
  assert.deepEqual(add(make('2.2.0', '2.8.0', 80)).errors, []);
  assert.deepEqual(catalogueRevoke(index, { ...opts, id, versions: ['1.0.0', '1.2.0'] }).errors, []);
  assert.deepEqual(read().plugins, []);
});

test('catalogue: releases for later Rigs go in newer; the entry stays what Rig 2.1 reads', () => {
  const index = join(tmp(), 'index.json');
  const opts = { key: A.pem, keyId: A.keyId, ...KEYS };
  const read = () => JSON.parse(readFileSync(index, 'utf8'));
  const M = (version, minRig, more = {}) => ({ ...MANIFEST, version, minRig, ...more });
  const zips = {};
  const add = (m, o = {}) => {
    const zip = (zips[`${m.version} ${m.minRig} ${m.name}`] ??= releaseZip(m));
    return catalogueAdd(index, { ...opts, zip, url: URL_OF(m), ...o });
  };
  /** Every release listed, as 'version minRig', the entry's own first. */
  const listed = () => read().plugins.flatMap((e) => [e, ...(e.newer || [])]).map((r) => `${r.version} ${r.minRig}`);
  const ok = (r, want) => {
    assert.deepEqual(r.errors, []);
    assert.deepEqual(listed(), want);
    assert.deepEqual(catalogueErrors(read(), KEYS), []);
  };
  ok(add(M('1.0.1', '2.1.0')), ['1.0.1 2.1.0']);
  const old = read().plugins[0];

  // a later Rig: beside the entry, which doesn't change
  let r = add(M('1.1.0', '2.2.0', { name: 'Signed Two', description: 'With a tab' }));
  ok(r, ['1.0.1 2.1.0', '1.1.0 2.2.0']);
  assert.deepEqual(r.notes, ['com.example.signed 1.1.0: added for Rig 2.2.0 and later', 'com.example.signed: 1.0.1 ' +
    'for Rig 2.1.0 and later, 1.1.0 for Rig 2.2.0 and later (Rig 2.1 sees only 1.0.1)']);
  const e = read().plugins[0];
  const { newer, ...own } = e;
  assert.deepEqual(own, { ...old, name: 'Signed Two' }, 'the entry is 1.0.1 still, with the newest name');
  assert.deepEqual(Object.keys(e), [...Object.keys(old), 'newer']);
  assert.deepEqual(Object.keys(newer[0]), ['version', 'minRig', 'description', 'zip', 'permissionsSummary']);
  assert.equal(newer[0].description, 'With a tab');
  assert.equal(newer[0].zip.url, URL_OF(M('1.1.0')));
  // the same Rig: in the place of the release it follows
  ok(add(M('1.0.2', '2.1.0')), ['1.0.2 2.1.0', '1.1.0 2.2.0']);
  assert.equal(read().plugins[0].name, 'Signed Two', 'an old line\'s fix keeps the name');
  ok(add(M('1.2.0', '2.2.0')), ['1.0.2 2.1.0', '1.2.0 2.2.0']);
  ok(add(M('1.3.0', '2.4.0')), ['1.0.2 2.1.0', '1.2.0 2.2.0', '1.3.0 2.4.0']);
  // between two; the same again; no summary
  ok(add(M('1.2.1', '2.3.0')), ['1.0.2 2.1.0', '1.2.0 2.2.0', '1.2.1 2.3.0', '1.3.0 2.4.0']);
  r = add(M('1.2.1', '2.3.0'), { summary: null });
  ok(r, ['1.0.2 2.1.0', '1.2.0 2.2.0', '1.2.1 2.3.0', '1.3.0 2.4.0']);
  assert.match(r.notes[0], /1\.2\.1: entry refreshed/);
  assert.equal('permissionsSummary' in read().plugins[0].newer[1], false);
  // refused: never picked (a newer one runs on the same Rig), other bytes, another kind
  const seq = read().seq;
  assert.match(add(M('1.1.5', '2.2.0')).errors.join(), /the catalogue has 1\.2\.0, newer than 1\.1\.5/);
  assert.match(add(M('1.2.0', '2.3.0', { name: 'Other' })).errors.join(), /1\.2\.0 is already listed with other bytes/);
  const content = { api: '1.0', id: MANIFEST.id, name: 'C', version: '2.0.0', minRig: '2.5.0', author: 'x',
    kind: 'integration', entry: 'main.js', license: 'MIT', permissions: { notify: true }, integration: {} };
  assert.match(add(content).errors.join(), /1\.0\.2 is listed as importer, not integration/);
  assert.equal(read().seq, seq, 'refusals write nothing');

  // revoke: one of newer; then the entry's own, and the next release is the entry
  r = catalogueRevoke(index, { ...opts, id: MANIFEST.id, versions: ['1.2.0'] });
  ok(r, ['1.0.2 2.1.0', '1.2.1 2.3.0', '1.3.0 2.4.0']);
  assert.match(r.notes.join(), /1\.2\.0 is no longer listed; 1\.0\.2 \(Rig 2\.1\.0\).* still is/);
  assert.match(add(M('1.2.0', '2.2.0')).errors.join(), /is revoked/);
  ok(catalogueRevoke(index, { ...opts, id: MANIFEST.id, versions: ['1.0.2'] }), ['1.2.1 2.3.0', '1.3.0 2.4.0']);
  assert.deepEqual(Object.keys(read().plugins[0]), ['id', 'name', 'version', 'minRig', 'description', 'kind', 'zip',
    'newer']);
  // a release for an earlier Rig than any listed
  ok(add(M('1.0.3', '2.1.0')), ['1.0.3 2.1.0', '1.2.1 2.3.0', '1.3.0 2.4.0']);
  // one that runs everywhere takes every place; all revoked: no entry
  ok(add(M('2.0.0', '2.1.0')), ['2.0.0 2.1.0']);
  assert.equal('newer' in read().plugins[0], false);
  ok(add(M('2.1.0', '2.2.0')), ['2.0.0 2.1.0', '2.1.0 2.2.0']);
  r = catalogueRevoke(index, { ...opts, id: MANIFEST.id, versions: ['2.0.0', '2.1.0'] });
  ok(r, []);
  assert.match(r.notes.join(), /2\.0\.0, 2\.1\.0 is no longer listed; add a fixed version/);

  // at most eight in newer
  for (let i = 0; i <= 8; i += 1) assert.deepEqual(add(M(`3.${i}.0`, `2.${i + 1}.0`)).errors, []);
  assert.equal(read().plugins[0].newer.length, 8);
  assert.match(add(M('3.9.0', '2.10.0')).errors.join(), /newer: at most 8 releases, not 9/);
  assert.equal(read().plugins[0].newer.length, 8, 'and nothing is written');
});

test('catalogue: a bad newer is named', () => {
  const index = join(tmp(), 'index.json');
  const opts = { key: A.pem, keyId: A.keyId, ...KEYS };
  for (const m of [MANIFEST, { ...MANIFEST, version: '1.3.0', minRig: '9.0.0' }]) {
    assert.deepEqual(catalogueAdd(index, { ...opts, zip: releaseZip(m), url: URL_OF(m) }).errors, []);
  }
  const { sig, ...cat } = JSON.parse(readFileSync(index, 'utf8'));
  /** The errors once `change` was made to the entry and the whole signed again. */
  const errors = (change) => {
    const c = structuredClone(cat);
    change(c.plugins[0], c);
    c.sig = signValue(createPrivateKey(readFileSync(A.pem)), c);
    return catalogueErrors(c, KEYS).join('\n');
  };
  assert.equal(errors(() => {}), '', 'signed again as it was');
  assert.equal(errors((e) => { e.newer = []; }), '', 'an empty list');
  const at = 'plugins\\[0\\]\\.newer\\[0\\]';
  for (const [change, want] of [
    [(e) => { e.newer = {}; }, 'newer: must be an array'],
    [(e) => { e.newer = ['1.3.0']; }, `${at}: not an object`],
    [(e) => { e.newer[0].version = '1.3'; }, `${at}\\.version: not semver`],
    [(e) => { delete e.newer[0].minRig; }, `${at}\\.minRig: not MAJOR`],
    [(e) => { e.newer[0].description = 4; }, `${at}\\.description: must be a string`],
    [(e) => { delete e.newer[0].zip; }, `${at}\\.zip: must be`],
    [(e) => { e.newer[0].zip.url = 'http://e.com/x.zip'; }, `${at}\\.zip\\.url`],
    [(e) => { e.newer[0].zip.sha256 = 'A'; }, `${at}\\.zip\\.sha256`],
    [(e) => { e.newer[0].zip.size = 0; }, `${at}\\.zip\\.size`],
    [(e) => { e.newer[0].permissionsSummary = 'x'; }, `${at}\\.permissionsSummary`],
    [(e) => { e.newer[0].version = e.version; }, `${at}: 1\\.2\\.0 must be above 1\\.2\\.0`],
    [(e) => { e.newer.push({ ...e.newer[0], minRig: '9.1.0' }); }, 'newer\\[1\\]: 1\\.3\\.0 must be above 1\\.3\\.0'],
    [(e) => { e.newer[0].minRig = e.minRig; }, `${at}: minRig .* must be above`],
    [(e, c) => { c.revoked.push({ id: e.id, versions: ['1.3.0'] }); }, 'com\\.example\\.signed 1\\.3\\.0 is revoked'],
  ]) assert.match(errors(change), new RegExp(want));
});

test('catalogue: tamper is caught, and a catalogue that fails is not built on', () => {
  const index = join(tmp(), 'index.json');
  const opts = { key: A.pem, keyId: A.keyId, ...KEYS };
  assert.equal(catalogueAdd(index, { ...opts, zip: releaseZip(), url: URL_OF(MANIFEST) }).ok, true);
  assert.equal(catalogueRevoke(index, { ...opts, id: 'com.example.gone', versions: ['0.1.0'] }).ok, true);
  const cat = JSON.parse(readFileSync(index, 'utf8'));
  assert.deepEqual(catalogueErrors(cat, KEYS), []);
  const mutations = {
    seq: (c) => { c.seq += 1; },
    generated: (c) => { c.generated = '2020-01-01T00:00:00.000Z'; },
    version: (c) => { c.plugins[0].version = '9.0.0'; },
    sha: (c) => { c.plugins[0].zip.sha256 = 'a'.repeat(64); },
    url: (c) => { c.plugins[0].zip.url = 'https://evil.example/com.example.signed-1.2.0.zip'; },
    summary: (c) => { c.plugins[0].permissionsSummary = []; },
    unrevoke: (c) => { c.revoked = []; },
    extraField: (c) => { c.note = 'hi'; },
    keyId: (c) => { c.keyId = B.keyId; },
    sig: (c) => { c.sig = c.sig.replace(/^./, (x) => (x === 'A' ? 'B' : 'A')); },
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    const c = structuredClone(cat);
    mutate(c);
    assert.match(catalogueErrors(c, KEYS).join(), /sig:/, name);
  }
  // shape errors are named
  const shape = structuredClone(cat);
  shape.seq = 0;
  shape.plugins[0].zip.size = -1;
  shape.plugins.push(structuredClone(shape.plugins[0]));
  assert.match(catalogueErrors(shape, KEYS).join(), /seq must be.*zip\.size.*listed twice/s);
  const listedRevoked = structuredClone(cat);
  listedRevoked.revoked.push({ id: MANIFEST.id, versions: ['1.2.0'] });
  assert.match(catalogueErrors(listedRevoked, KEYS).join(), /com\.example\.signed 1\.2\.0 is revoked/);
  // a tampered file on disk: add and sign refuse to build on it
  writeFileSync(index, JSON.stringify({ ...cat, seq: cat.seq + 5 }));
  assert.match(catalogueSign(index, opts).errors.join(), /does not verify/);
  writeFileSync(index, '{');
  assert.match(catalogueSign(index, opts).errors.join(), /not JSON/);
});

test('catalogue CLI, and catalogue verify of a missing file', () => {
  const index = join(tmp(), 'index.json');
  const zip = releaseZip();
  const lines = [];
  const io = { log: (s) => lines.push(s), error: (s) => lines.push(s) };
  const base = ['--index', index, '--key', A.pem, '--key-id', A.keyId, ...TRUST];
  assert.equal(main(['catalogue', 'add', ...base, '--zip', zip, '--url', URL_OF(MANIFEST)], io), 0, lines.join('\n'));
  assert.match(lines.at(-1), /seq 1, signed by test-a/);
  assert.equal(main(['catalogue', 'verify', index, ...TRUST], io), 0);
  assert.match(lines.at(-1), /seq 1, 1 plugin\(s\), 0 revocation\(s\)/);
  assert.equal(main(['catalogue', 'verify', index], io), 1, 'only the pinned keys by default');
  assert.equal(main(['catalogue', 'revoke', ...base, '--id', MANIFEST.id, '--version', '1.0.0', '--version',
    '1.1.0'], io), 0);
  assert.equal(main(['catalogue', 'sign', ...base], io), 0);
  assert.equal(JSON.parse(readFileSync(index, 'utf8')).seq, 3);
  assert.equal(main(['catalogue', 'add', ...base, '--zip', zip, '--url', URL_OF(MANIFEST), '--summary', 'x',
    '--no-summary'], io), 2);
  assert.equal(main(['catalogue', 'add', ...base, '--zip', zip], io), 2, '--url is required');
  assert.equal(main(['catalogue', 'nope', ...base], io), 2);
  assert.equal(main(['catalogue', 'verify', join(tmp(), 'missing.json')], io), 1);
  assert.equal(main(['catalogue', 'add', '--index', index, '--key', A.pem, '--zip', zip, '--url', URL_OF(MANIFEST),
    '--trust', 'broken'], io), 2);
});

test('compareSemver and summarizePermissions', () => {
  const order = ['0.9.0', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2',
    '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.0.1', '1.10.0', '2.0.0'];
  for (let i = 0; i < order.length - 1; i++) {
    assert.equal(compareSemver(order[i], order[i + 1]), -1, `${order[i]} < ${order[i + 1]}`);
    assert.equal(compareSemver(order[i + 1], order[i]), 1);
  }
  assert.equal(compareSemver('1.0.0+build.1', '1.0.0'), 0);
  const setflow = JSON.parse(readFileSync(join(ROOT, 'examples/manifests/setflow.json'), 'utf8'));
  assert.deepEqual(summarizePermissions({ ...setflow, permissions: { ...setflow.permissions, notify: true } }), [
    'Sees the current song, the set list, the playing snapshot and your library\'s song list',
    'Controls Rig (7 actions)', 'Connects to a device on your local network',
    'Adds 2 controls to MIDI Learn and pedals', 'Shows short messages in Rig']);
  assert.deepEqual(summarizePermissions({ permissions: { read: [{ pick: 'folder', label: 'x', types: ['wav'] }],
    write: ['samples', 'pads'], convert: true, net: [{ proto: 'https', host: 'api.example.com', port: 443,
      scope: 'internet' }] } }), ['Reads files or folders you pick', 'Adds samples and pads to your library',
    'Converts audio', 'Connects to the internet: api.example.com']);
  assert.deepEqual(summarizePermissions({ permissions: {} }), ['Asks for no permissions']);
});

test('keygen: mode 600, public.txt, no overwrite, never inside a git work tree', () => {
  const dir = join(tmp(), 'keys', 'rig-2027-a');
  const r = keygen(dir, 'rig-2027-a');
  assert.equal(r.ok, true, r.errors.join());
  assert.equal(statSync(join(dir, 'private.pem')).mode & 0o777, 0o600);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  const pub = readFileSync(join(dir, 'public.txt'), 'utf8');
  assert.equal(pub, `rig-2027-a ${r.publicKey}\n`);
  assert.equal(Buffer.from(r.publicKey, 'base64').length, 32);
  assert.match(keygen(dir, 'rig-2027-a').errors.join(), /exists; not overwritten/);
  assert.match(keygen(join(tmp(), 'k'), 'bad id!').errors.join(), /key id/);
  const repo = tmp();
  mkdirSync(join(repo, '.git'));
  assert.match(keygen(join(repo, 'deep', 'keys'), 'rig-2027-b').errors.join(), /inside a git work tree/);
  // the new key signs, once trusted
  const d = plugin();
  assert.equal(sign(d, { key: join(dir, 'private.pem'), keyId: 'rig-2027-a',
    keys: { 'rig-2027-a': r.publicKey } }).ok, true);
  const lines = [];
  assert.equal(main(['keygen', join(tmp(), 'k2'), 'rig-2027-c'], { log: (s) => lines.push(s), error: (s) =>
    lines.push(s) }), 0);
  assert.match(lines.join('\n'), /PINNED_KEYS/);
});

test('the pinned keys are the two Rig pins', () => {
  assert.deepEqual(PINNED_KEYS, {
    'rig-2026-a': 'x9wp6s0lHl/J1zwWHTNXeSqA3TgPe0kUqlxhe27xA0I=',
    'rig-2026-b': 'p58rGfwuQ66QXeuowsLkQCEdBRIaQNdcYkEHfP9DPJQ=',
  });
  assert.ok(Object.isFrozen(PINNED_KEYS));
});

test('vectors: test/vectors/ is exactly what the tools make today, and every must-fail case fails', () => {
  const { dir, files } = buildVectors();
  made.push(dir);
  assert.deepEqual(vectorFiles(), [...files].sort());
  for (const f of files) {
    assert.ok(readFileSync(join(dir, f)).equals(readFileSync(join(VECTORS_DIR, f))), `test/vectors/${f} is stale ` +
      '(node test/lib/vectors.mjs --write, after a deliberate change)');
  }
  const v = JSON.parse(readFileSync(join(VECTORS_DIR, 'vectors.json'), 'utf8'));
  const keys = { keys: VECTOR_KEYS };
  assert.deepEqual(VECTOR_KEYS, { [v.key.keyId]: v.key.publicKey });
  for (const c of v.canonical) assert.equal(canonicalJSON(c.value), c.canonical, c.about);
  assert.deepEqual(verify(join(VECTORS_DIR, 'plugin'), keys).errors, []);
  assert.deepEqual(verifyZip(readFileSync(join(VECTORS_DIR, v.signature.zip)), keys).errors, []);
  const cat = JSON.parse(readFileSync(join(VECTORS_DIR, 'index.json'), 'utf8'));
  assert.deepEqual(catalogueErrors(cat, keys), []);
  const { sig, ...signed } = cat;
  assert.equal(canonicalJSON(signed), v.catalogue.payload);
  assert.equal(sig, v.catalogue.sig);
  const later = JSON.parse(readFileSync(join(VECTORS_DIR, v.catalogueNewer.file), 'utf8'));
  assert.deepEqual(catalogueErrors(later, keys), []);
  const { sig: laterSig, ...laterSigned } = later;
  assert.equal(canonicalJSON(laterSigned), v.catalogueNewer.payload);
  assert.equal(laterSig, v.catalogueNewer.sig);
  for (const p of v.catalogueNewer.picks) {
    const all = [later.plugins[0], ...later.plugins[0].newer];
    const fits = all.filter((x) => compareSemver(x.minRig, p.rig) <= 0);
    const got = fits.at(-1) || all[0]; // both go up through the list
    assert.deepEqual({ rig: p.rig, version: got.version, minRig: got.minRig, fits: fits.length > 0 }, p);
  }
  for (const c of v.mustFail.catalogues) assert.notDeepEqual(catalogueErrors(c.index, keys), [], c.about);
  for (const c of v.mustFail.signatures) {
    const d = join(tmp(), 'v');
    cpSync(join(VECTORS_DIR, 'plugin'), d, { recursive: true });
    writeFileSync(join(d, 'SIGNATURE.json'), JSON.stringify(c.signature));
    assert.equal(verify(d, keys).ok, false, c.about);
  }
});
