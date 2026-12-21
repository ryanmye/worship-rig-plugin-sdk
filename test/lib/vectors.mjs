// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// Test vectors for other implementations (Rig's Swift side): a fixed throwaway key, a signed plugin, its zip, a
// signed catalogue, canonical JSON cases and a few that must fail. Everything is deterministic (Ed25519 signatures
// are), so test/vectors.test.mjs rebuilds them and compares bytes.
//
//   node test/lib/vectors.mjs --write     rewrite test/vectors/ (only after a deliberate format change)
//
// The key's seed is public, here: it is a test key, and Rig never trusts it.

import { createHash, createPrivateKey } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { canonicalJSON, rawPublicKey, sign, pack, catalogueAdd, catalogueRevoke, signValue } from '../../tools/rigp.mjs';

export const VECTORS_DIR = fileURLToPath(new URL('../vectors/', import.meta.url));
export const VECTOR_KEY_ID = 'test-vector';
const SEED = createHash('sha256').update('worship-rig plugin test vector key; never trusted by Rig').digest();
export const VECTOR_KEY = createPrivateKey({
  key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), SEED]), format: 'der', type: 'pkcs8',
});
export const VECTOR_KEYS = { [VECTOR_KEY_ID]: rawPublicKey(VECTOR_KEY) };
const NOW = new Date('2026-12-19T12:00:00.000Z');
const ID = 'com.example.vector';
const VERSION = '1.0.0';
const URL_BASE = 'https://github.com/example/rig-vector-plugin/releases/download';
/** Later releases for index-newer.json: [version, minRig]. */
const LATER = [['1.1.0', '2.2.0'], ['1.10.0', '2.4.0']];

const MANIFEST = {
  api: '1.0', id: ID, name: 'Vector', version: VERSION, author: 'Example',
  description: 'A test plugin for signature vectors — café ✓ "quoted" / slash',
  kind: 'importer', minRig: '2.1.0', entry: 'main.js', license: 'MIT',
  permissions: { write: ['pads'] }, importer: { outputs: ['pads'] },
};

const CANONICAL_CASES = [
  { about: 'keys sorted at every level; arrays keep their order', value: { b: 1, a: [3, { d: null, c: true }] } },
  { about: 'empty containers', value: { y: [], x: {} } },
  { about: 'integers only', value: { zero: 0, neg: -5, big: 9007199254740991 } },
  { about: 'strings as JSON.stringify writes them: only ", \\ and controls below U+0020 escaped (\\b \\f \\n \\r \\t ' +
    'short, others \\u00xx lowercase); "/", DEL, U+2028 and non-ASCII stay raw UTF-8',
    value: { s: 'q" b\\ /slash\ttab\nnl\u0001ctl\u007fdel\u2028ls é→✓😀' } },
  { about: 'key order is by UTF-16 code unit, as JavaScript sorts (U+1F600 is D83D DE00, so before U+FB00); the ' +
    'signed formats only ever hold ASCII keys', value: { 'ﬀ': 1, '😀': 2, 'é': 3, '_': 4, a: 5, Z: 6 } },
];

function stage() {
  const dir = mkdtempSync(join(tmpdir(), 'rigp-vectors-'));
  const plugin = join(dir, 'plugin');
  mkdirSync(join(plugin, 'lib'), { recursive: true });
  writeFileSync(join(plugin, 'manifest.json'), `${JSON.stringify(MANIFEST, null, 2)}\n`);
  writeFileSync(join(plugin, 'main.js'), "import { hello } from './lib/util.js';\nhello();\n");
  writeFileSync(join(plugin, 'lib', 'util.js'), 'export function hello() {}\n');
  return { dir, plugin };
}

/**
 * Build every vector file in a temp folder.
 * @returns {{dir: string, files: string[]}} files: paths relative to dir
 */
export function buildVectors() {
  const { dir, plugin } = stage();
  const s = sign(plugin, { key: VECTOR_KEY, keyId: VECTOR_KEY_ID, keys: VECTOR_KEYS });
  if (!s.ok) throw new Error(s.errors.join('\n'));
  const zipName = `${ID}-${VERSION}.zip`;
  const p = pack(plugin, join(dir, zipName), { keys: VECTOR_KEYS });
  if (!p.ok) throw new Error(p.errors.join('\n'));
  const index = join(dir, 'index.json');
  const opts = { key: VECTOR_KEY, keyId: VECTOR_KEY_ID, keys: VECTOR_KEYS, now: NOW };
  const rv = catalogueRevoke(index, { ...opts, id: 'com.example.withdrawn', versions: ['0.9.0', '0.9.1'] });
  if (!rv.ok) throw new Error(rv.errors.join('\n'));
  const a = catalogueAdd(index, { ...opts, zip: join(dir, zipName), url: `${URL_BASE}/v${VERSION}/${zipName}` });
  if (!a.ok) throw new Error(a.errors.join('\n'));
  // the same catalogue with later releases for later Rigs (their zips aren't kept)
  const indexNewer = join(dir, 'index-newer.json');
  cpSync(index, indexNewer);
  for (const [version, minRig] of LATER) {
    const d = join(dir, `plugin-${version}`);
    cpSync(plugin, d, { recursive: true });
    rmSync(join(d, 'SIGNATURE.json'));
    writeFileSync(join(d, 'manifest.json'), `${JSON.stringify({ ...MANIFEST, version, minRig }, null, 2)}\n`);
    const name = `${ID}-${version}.zip`;
    for (const step of [() => sign(d, { key: VECTOR_KEY, keyId: VECTOR_KEY_ID, keys: VECTOR_KEYS }),
      () => pack(d, join(dir, name), { keys: VECTOR_KEYS }),
      () => catalogueAdd(indexNewer, { ...opts, zip: join(dir, name), url: `${URL_BASE}/v${version}/${name}` })]) {
      const r = step();
      if (!r.ok) throw new Error(r.errors.join('\n'));
    }
  }

  const sigDoc = JSON.parse(readFileSync(join(plugin, 'SIGNATURE.json'), 'utf8'));
  const cat = JSON.parse(readFileSync(index, 'utf8'));
  const { sig: catSig, ...catSigned } = cat;
  const { sig: newerSig, ...newerSigned } = JSON.parse(readFileSync(indexNewer, 'utf8'));
  /** The newer catalogue with its entry changed, signed again: only the shape is wrong. */
  const resigned = (change) => {
    const o = structuredClone(newerSigned);
    change(o.plugins[0]);
    return { ...o, sig: signValue(VECTOR_KEY, o) };
  };
  const sigPayload = { id: ID, version: VERSION, files: sigDoc.files };
  const badHash = { ...sigDoc.files, 'main.js': '0'.repeat(64) };
  const vectors = {
    about: 'Worship Rig plugin signing vectors (spec sections 16 and 19). The key is a throwaway test key whose seed ' +
      'is public in test/lib/vectors.mjs: trust it in tests only, never in an app build.',
    key: { keyId: VECTOR_KEY_ID, publicKey: VECTOR_KEYS[VECTOR_KEY_ID] },
    canonical: CANONICAL_CASES.map((c) => ({ ...c, canonical: canonicalJSON(c.value) })),
    signature: {
      plugin: 'plugin/', file: 'plugin/SIGNATURE.json', zip: zipName, zipSha256: p.sha256, zipSize: p.size,
      payload: canonicalJSON(sigPayload), sig: sigDoc.sig,
    },
    catalogue: { file: 'index.json', payload: canonicalJSON(catSigned), sig: catSig },
    catalogueNewer: {
      about: 'an entry with later releases for later Rigs (newer); picks: the release each Rig works with, and ' +
        'whether it can run it (fits: false is "needs a later Rig", naming that release\'s minRig)',
      file: 'index-newer.json', payload: canonicalJSON(newerSigned), sig: newerSig,
      picks: [
        { rig: '2.0.2', version: '1.0.0', minRig: '2.1.0', fits: false },
        { rig: '2.1.2', version: '1.0.0', minRig: '2.1.0', fits: true },
        { rig: '2.2.0', version: '1.1.0', minRig: '2.2.0', fits: true },
        { rig: '2.3.9', version: '1.1.0', minRig: '2.2.0', fits: true },
        { rig: '2.4.0', version: '1.10.0', minRig: '2.4.0', fits: true },
      ],
    },
    mustFail: {
      signatures: [
        { about: 'a file hash changed after signing', signature: { ...sigDoc, files: badHash } },
        { about: 'the signature of a different version', signature: { ...sigDoc,
          sig: signValue(VECTOR_KEY, { ...sigPayload, version: '1.0.1' }) } },
        { about: 'an unknown key id', signature: { ...sigDoc, keyId: 'rig-1999-z' } },
        { about: 'not 64 bytes of base64', signature: { ...sigDoc, sig: sigDoc.sig.slice(4) } },
      ],
      catalogues: [
        { about: 'seq changed after signing', index: { ...cat, seq: cat.seq + 1 } },
        { about: 'a zip hash changed after signing', index: { ...cat, plugins: cat.plugins.map((e) => (
          { ...e, zip: { ...e.zip, sha256: 'f'.repeat(64) } })) } },
        { about: 'a revocation removed after signing', index: { ...cat, revoked: [] } },
        { about: 'an unknown key id', index: { ...cat, keyId: 'rig-1999-z' } },
        { about: 'a newer release taken out after signing', index: { ...newerSigned, sig: newerSig,
          plugins: newerSigned.plugins.map((e) => ({ ...e, newer: e.newer.slice(1) })) } },
        { about: 'signed, but newer holds a version below the entry\'s',
          index: resigned((e) => { e.newer[0].version = '0.9.0'; }) },
        { about: 'signed, but newer lists a version twice',
          index: resigned((e) => { e.newer[1].version = e.newer[0].version; }) },
        { about: 'signed, but newer holds nine releases', index: resigned((e) => {
          e.newer = Array.from({ length: 9 }, (_, i) => ({ ...e.newer[0], version: `1.${i + 1}.0`,
            minRig: `2.${i + 2}.0` }));
        }) },
      ],
    },
  };
  // DEL, C1 controls and U+2028/9 escaped, so the file holds no invisible characters (it parses to the same strings)
  const text = JSON.stringify(vectors, null, 2).replace(/[\u007f-\u009f\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  writeFileSync(join(dir, 'vectors.json'), `${text}\n`);
  const files = ['vectors.json', 'index.json', 'index-newer.json', zipName, 'plugin/SIGNATURE.json',
    'plugin/manifest.json', 'plugin/main.js', 'plugin/lib/util.js'];
  return { dir, files };
}

/** Rewrite test/vectors/ from a fresh build. */
export function writeVectors() {
  const { dir, files } = buildVectors();
  rmSync(VECTORS_DIR, { recursive: true, force: true });
  for (const f of files) {
    mkdirSync(join(VECTORS_DIR, f, '..'), { recursive: true });
    cpSync(join(dir, f), join(VECTORS_DIR, f));
  }
  rmSync(dir, { recursive: true, force: true });
  return files;
}

/** Every file under test/vectors/, relative. */
export function vectorFiles() {
  const out = [];
  const walk = (rel) => {
    for (const e of readdirSync(join(VECTORS_DIR, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r);
      else out.push(r);
    }
  };
  walk('');
  return out.sort();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv[2] !== '--write') {
    console.error('usage: node test/lib/vectors.mjs --write');
    process.exitCode = 2;
  } else {
    for (const f of writeVectors()) console.log(`wrote test/vectors/${f}`);
  }
}
