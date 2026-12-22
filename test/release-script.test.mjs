// tools/release-plugin.sh, in --dry-run only: it signs, packs, verifies and updates a copy of the catalogue, and
// writes nothing to the checkout. A real run (gh) is never made here.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { rawPublicKey } from '../tools/rigp.mjs';

const SCRIPT = fileURLToPath(new URL('../tools/release-plugin.sh', import.meta.url));
const made = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'rig-release-test-'));
  made.push(d);
  return d;
};
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
const ENV = { ...process.env, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test', GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, env: ENV, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};

function fixture() {
  const root = tmp();
  const repo = join(root, 'rig-example-plugin');
  mkdirSync(join(repo, 'plugin'), { recursive: true });
  writeFileSync(join(repo, 'README.md'), 'not part of the plugin\n');
  writeFileSync(join(repo, '.gitignore'), '*.zip\n');
  writeFileSync(join(repo, 'plugin', 'manifest.json'), JSON.stringify({
    api: '1.0', id: 'com.example.released', name: 'Released', version: '2.0.0', author: 'Example',
    kind: 'importer', minRig: '2.1.0', entry: 'main.js', license: 'MIT', permissions: { write: ['pads'] },
    importer: { outputs: ['pads'] } }, null, 2));
  writeFileSync(join(repo, 'plugin', 'main.js'), 'export {};\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  // an uncommitted file in the plugin folder is not released (git archive of HEAD)
  writeFileSync(join(repo, 'plugin', 'scratch.js'), 'nope\n');
  const checkout = join(root, 'worship-rig');
  mkdirSync(join(checkout, 'docs', 'site'), { recursive: true });
  const { privateKey } = generateKeyPairSync('ed25519');
  const keyDir = join(root, 'keys');
  mkdirSync(keyDir);
  const pem = join(keyDir, 'test.pem');
  writeFileSync(pem, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  return { repo, checkout, pem, trust: `test-rel=${rawPublicKey(privateKey)}` };
}

const run = (args) => spawnSync('bash', [SCRIPT, ...args], { env: ENV, encoding: 'utf8', input: '' });

test('dry run: signs, packs, verifies, updates a catalogue copy, prints the plan, writes nothing', () => {
  const f = fixture();
  const r = run(['--dry-run', '--key-id', 'test-rel', '--trust', f.trust, join(f.repo, 'plugin'), f.pem, f.checkout]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /signed com\.example\.released 2\.0\.0 with test-rel: 2 files/);
  assert.match(r.stdout, /every file matches SIGNATURE\.json, signed by test-rel/);
  assert.match(r.stdout, /3 files, sha256 [0-9a-f]{64}, size \d+, signed/);
  assert.match(r.stdout, /index\.json: seq 1, signed by test-rel/);
  assert.match(r.stdout, /gh release create v2\.0\.0 --repo ryanmye\/rig-example-plugin --target [0-9a-f]{40}/);
  assert.match(r.stdout, /https:\/\/github\.com\/ryanmye\/rig-example-plugin\/releases\/download\/v2\.0\.0\/com\.example\.released-2\.0\.0\.zip/);
  assert.match(r.stdout, /dry run: nothing published/);
  assert.match(r.stderr, /uncommitted changes/);
  assert.match(r.stderr, /not on any remote branch/);
  assert.equal(existsSync(join(f.checkout, 'docs', 'site', 'plugins')), false, 'the checkout is untouched');
  assert.deepEqual(readdirSync(join(f.repo, 'plugin')).sort(), ['main.js', 'manifest.json', 'scratch.js'],
    'no SIGNATURE.json or zip left in the plugin repo');
});

test('dry run with an origin remote and an existing catalogue; --repo wins', () => {
  const f = fixture();
  git(f.repo, 'remote', 'add', 'origin', 'git@github.com:someone/rig-thing.git');
  const r = run(['--dry-run', '--key-id', 'test-rel', '--trust', f.trust, join(f.repo, 'plugin'), f.pem, f.checkout]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /--repo someone\/rig-thing /);
  const r2 = run(['--dry-run', '--repo', 'other/repo', '--key-id', 'test-rel', '--trust', f.trust,
    join(f.repo, 'plugin'), f.pem, f.checkout]);
  assert.match(r2.stdout, /--repo other\/repo /);
  // a catalogue that doesn't verify stops the run
  mkdirSync(join(f.checkout, 'docs', 'site', 'plugins'));
  writeFileSync(join(f.checkout, 'docs', 'site', 'plugins', 'index.json'), '{"seq": 1}');
  const r3 = run(['--dry-run', '--key-id', 'test-rel', '--trust', f.trust, join(f.repo, 'plugin'), f.pem, f.checkout]);
  assert.notEqual(r3.status, 0);
  assert.match(r3.stderr, /does not verify/);
  assert.equal(readFileSync(join(f.checkout, 'docs', 'site', 'plugins', 'index.json'), 'utf8'), '{"seq": 1}');
});

test('a release for a later Rig is listed beside the one for this Rig', () => {
  const f = fixture();
  const manifest = join(f.repo, 'plugin', 'manifest.json');
  const index = join(f.checkout, 'docs', 'site', 'plugins', 'index.json');
  const release = (version, minRig) => {
    const m = JSON.parse(readFileSync(manifest, 'utf8'));
    writeFileSync(manifest, JSON.stringify({ ...m, version, minRig }, null, 2));
    git(f.repo, 'add', 'plugin/manifest.json');
    git(f.repo, 'commit', '-q', '--allow-empty', '-m', version);
    const r = run(['--dry-run', '--keep', '--key-id', 'test-rel', '--trust', f.trust, join(f.repo, 'plugin'), f.pem,
      f.checkout]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const stage = /staging kept: (.+)/.exec(r.stdout)[1];
    made.push(stage);
    return { out: r.stdout, staged: join(stage, 'index.json') };
  };
  const listed = (p) => JSON.parse(readFileSync(p, 'utf8')).plugins
    .flatMap((e) => [e, ...(e.newer || [])]).map((x) => `${x.version} ${x.minRig}`);
  const first = release('2.0.0', '2.1.0');
  assert.deepEqual(listed(first.staged), ['2.0.0 2.1.0']);
  // what a real run would have written
  mkdirSync(join(f.checkout, 'docs', 'site', 'plugins'));
  const publish = (r) => writeFileSync(index, readFileSync(r.staged));
  publish(first);
  const second = release('2.1.0', '2.2.0');
  assert.deepEqual(listed(second.staged), ['2.0.0 2.1.0', '2.1.0 2.2.0'], 'the entry is still what Rig 2.1 can run');
  assert.match(second.out, /2\.0\.0 for Rig 2\.1\.0 and later, 2\.1\.0 for Rig 2\.2\.0 and later/);
  assert.match(second.out, /\(Rig 2\.1 sees only 2\.0\.0\)/);
  assert.deepEqual(listed(index), ['2.0.0 2.1.0'], 'a dry run leaves the checkout alone');
  publish(second);
  const third = release('2.0.1', '2.1.0');
  assert.deepEqual(listed(third.staged), ['2.0.1 2.1.0', '2.1.0 2.2.0'], 'a fix for Rig 2.1 takes the entry\'s place');
});

test('--help prints the usage from the header', () => {
  const r = run(['--help']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^ *tools\/release-plugin\.sh \[--dry-run\]/);
  assert.match(r.stderr, /--yes +skip the y\/N question.*\n\nA real run prints the plan.*\n$/);
});

test('refusals: --trust outside a dry run, a key that is not the pinned one, bad arguments', () => {
  const f = fixture();
  const r = run(['--key-id', 'test-rel', '--trust', f.trust, join(f.repo, 'plugin'), f.pem, f.checkout]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--trust is for --dry-run only/);
  const r2 = run(['--dry-run', join(f.repo, 'plugin'), f.pem, f.checkout]);
  assert.notEqual(r2.status, 0);
  assert.match(r2.stderr, /this key is not rig-2026-a/);
  assert.equal(run(['--dry-run', join(f.repo, 'plugin'), f.pem]).status, 2);
  assert.equal(run(['--bogus', join(f.repo, 'plugin'), f.pem, f.checkout]).status, 2);
  assert.match(run(['--dry-run', f.checkout, f.pem, f.checkout]).stderr, /no manifest\.json/);
  assert.match(run(['--dry-run', join(f.repo, 'plugin'), f.pem, f.repo]).stderr, /no docs\/site/);
});

test('--yes is accepted (it skips only the y/N question; a dry run still publishes nothing)', () => {
  const f = fixture();
  const r = run(['--dry-run', '--yes', '--key-id', 'test-rel', '--trust', f.trust, join(f.repo, 'plugin'), f.pem,
    f.checkout]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /dry run: nothing published/);
  assert.equal(existsSync(join(f.checkout, 'docs', 'site', 'plugins')), false, 'the checkout is untouched');
});
