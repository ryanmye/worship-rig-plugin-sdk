#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// rigp: the Worship Rig plugin tool. Node 22, zero dependencies (node:crypto signs and checks Ed25519).
//
//   rigp validate <dir | manifest.json>          schema + checks a schema can't make + files on disk
//   rigp sign <dir> --key <private.pem>          write SIGNATURE.json (spec section 16)
//   rigp verify <dir | plugin.zip>               SIGNATURE.json: every file's hash, and the signature
//   rigp pack <dir> [-o out.zip]                 a deterministic zip (stored, not compressed)
//   rigp sounds pack|check ...                   the sampled sounds that come with a plugin (spec section 9.12)
//   rigp catalogue add|revoke|sign|verify ...    the signed plugin catalogue (spec section 19)
//   rigp keygen <out-dir> <key-id>               a new Ed25519 key pair, for a key rotation
//
// Exit codes: 0 ok, 1 problems found, 2 bad usage.

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign as edSign,
  verify as edVerify } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { lstatSync, readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync, realpathSync, renameSync,
  statSync } from 'node:fs';
import { join, resolve, basename, dirname, relative, isAbsolute } from 'node:path';
import { isIP } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compile, formatErrors } from './schema-lite.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
/** The API version this rigp checks against. */
export const API_VERSION = '1.7';
const SIGNATURE = 'SIGNATURE.json';
const MANIFEST = 'manifest.json';

const MANIFEST_SCHEMA = JSON.parse(readFileSync(join(HERE, '..', 'spec', 'manifest.schema.json'), 'utf8'));
let manifestValidator = null;
function manifestSchemaValidator() {
  if (!manifestValidator) manifestValidator = compile(MANIFEST_SCHEMA);
  return manifestValidator;
}
/** The schema's own path rule, so packaged file names follow exactly what manifest paths follow (review N7). */
const REL_PATH = new RegExp(MANIFEST_SCHEMA.$defs.relPath.pattern, 'u');
const REL_PATH_MAX = MANIFEST_SCHEMA.$defs.relPath.maxLength;
/** All settings defaults together, as JSON (the host's cap on stored settings, spec §5.2). */
export const SETTINGS_MAX_BYTES = 16384;

function ipv4(host) {
  return isIP(host) === 4 ? host.split('.').map(Number) : null;
}

/**
 * Why a literal `net` host can't be used with its scope, or null (reviews N10, R2-N3). Host names pass here: Rig
 * checks them after DNS. Never allowed: loopback, unspecified, broadcast, multicast, reserved and CGNAT (100.64/10)
 * addresses, IPv4 written any way but dotted decimal (`0x7f000001`, `0177.0.0.1`, `127.1`, which inet_aton reads as
 * loopback), and IPv6 under ::/16 (which holds ::1, ::, and the mapped and compatible IPv4 forms). `lan` needs a
 * private, link-local or ULA address, and `internet` a public one.
 * @param {string} host
 * @param {'lan'|'internet'} scope
 * @returns {string|null}
 */
export function netHostProblem(host, scope) {
  const h = host.toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost')) return 'loopback is never allowed';
  const v4 = ipv4(h);
  if (v4) {
    if (v4[0] === 127 || v4[0] === 0) return 'loopback and unspecified addresses are never allowed';
    if (v4[0] >= 224) return 'multicast, broadcast and reserved addresses are never allowed';
    if (v4[0] === 100 && v4[1] >= 64 && v4[1] <= 127) return 'CGNAT addresses (100.64/10) are never allowed';
    const priv = v4[0] === 10 || (v4[0] === 172 && v4[1] >= 16 && v4[1] <= 31) || (v4[0] === 192 && v4[1] === 168) ||
      (v4[0] === 169 && v4[1] === 254);
    if (scope === 'lan' && !priv) return 'a lan address must be private (10/8, 172.16/12, 192.168/16) or link-local';
    if (scope === 'internet' && priv) return 'a private address is scope lan, not internet';
    return null;
  }
  if (isIP(h) === 6) {
    if (h.includes('.')) return 'write an IPv4 address in its IPv4 form';
    // The first 16 bits, read as a number, so written-out forms need no normalising: 0:0:0:0:0:0:0:1, 0000::1 and
    // ::1 all give 0 (review R2-N3).
    const first = h.startsWith('::') ? 0 : parseInt(h.split(':')[0], 16);
    if (first === 0) return 'loopback, unspecified and IPv4-mapped addresses (::/16) are never allowed';
    if ((first & 0xff00) === 0xff00) return 'multicast addresses are never allowed';
    const priv = (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
    if (scope === 'lan' && !priv) return 'a lan IPv6 address must be ULA (fc00::/7) or link-local (fe80::/10)';
    if (scope === 'internet' && priv) return 'a ULA or link-local address is scope lan, not internet';
    return null;
  }
  if (h.split('.').every((l) => /^(0x[0-9a-f]*|[0-9]+)$/.test(l))) {
    return 'write an IPv4 address as four decimal numbers (no hex, octal or short forms)';
  }
  if (!/[a-z]/.test(h) || h.startsWith('.') || h.endsWith('.') || h.includes('..') || h.includes(':')) {
    return 'not a host name or IP address';
  }
  return null;
}

/**
 * Checks a manifest that already passed the schema, for rules a schema can't express.
 * @param {object} m the manifest
 * @returns {{errors: string[], warnings: string[]}}
 */
export function checkManifest(m) {
  const errors = [];
  const warnings = [];
  const [major, minor] = m.api.split('.').map(Number);
  const [myMajor, myMinor] = API_VERSION.split('.').map(Number);
  if (major !== myMajor) errors.push(`/api: API ${m.api} is not API ${myMajor}.x`);
  else if (minor > myMinor) errors.push(`/api: needs API ${m.api}; this rigp knows ${API_VERSION}`);

  if (major === 1 && minor === 3) {
    // API 1.3 (Rig 2.4, spec/api.md §9.5): play.notes `fade`. An older Rig refuses the manifest, so it must say so
    const [a, b] = m.minRig.split('.').map(Number);
    if (a < 2 || (a === 2 && b < 4)) errors.push(`/minRig: API 1.3 needs Worship Rig 2.4.0 or later (it says ${m.minRig})`);
  }

  if (major === 1 && minor === 4) {
    // API 1.4 (Rig 2.5, spec/api.md §9.10, §9.11): the same
    const [a, b] = m.minRig.split('.').map(Number);
    if (a < 2 || (a === 2 && b < 5)) errors.push(`/minRig: API 1.4 needs Worship Rig 2.5.0 or later (it says ${m.minRig})`);
  }
  if (major === 1 && minor === 5) {
    // API 1.5 (Rig 2.6, spec/api.md §9.6 `mini`): the same
    const [a, b] = String(m.minRig).split('.').map(Number);
    if (a < 2 || (a === 2 && b < 6)) errors.push(`/minRig: API 1.5 needs Worship Rig 2.6.0 or later (it says ${m.minRig})`);
  }
  if (major === 1 && minor === 6) {
    // API 1.6 (Rig 2.8: more sounds and options, a song's `halfMemory` and `reach`): the same
    const [a, b] = String(m.minRig).split('.').map(Number);
    if (a < 2 || (a === 2 && b < 8)) errors.push(`/minRig: API 1.6 needs Worship Rig 2.8.0 or later (it says ${m.minRig})`);
  }
  if (major === 1 && minor === 7) {
    // API 1.7 (Rig 2.9: `keys`, `away` and `room`, a sound pack): the same
    const [a, b] = String(m.minRig).split('.').map(Number);
    if (a < 2 || (a === 2 && b < 9)) errors.push(`/minRig: API 1.7 needs Worship Rig 2.9.0 or later (it says ${m.minRig})`);
  }
  if (m.permissions && m.permissions.songs !== undefined && major === 1 && minor < 4) {
    errors.push('/permissions/songs: needs "api": "1.4"');
  }

  if (/^com\.ryanmye(\.|$)/.test(m.id)) {
    // Ruling (k), review N4: not enforced in Rig 2.0 (the developer switch is the gate); enforced with 2.1 signing.
    warnings.push('/id: com.ryanmye.* is reserved for Ryan\'s plugins (from Rig 2.1 it installs only with his ' +
      'signature); third-party plugins use their own id');
  } else {
    for (const field of ['name', 'description']) {
      const text = m[field];
      if (typeof text !== 'string') continue;
      if (/\bofficial\b/i.test(text) || /worship rig/i.test(text.replace(/\bfor worship rig\b/gi, ''))) {
        warnings.push(`/${field}: may say "for Worship Rig", but may not use the name otherwise or claim to be ` +
          'official');
      }
    }
  }
  if (m.permissions && m.permissions.play !== undefined) {
    // API 1.1 (Rig 2.2, spec/api.md §9.5): Rig refuses `play` in a 1.0 manifest, and a Rig before 2.2 has no `play`
    if (major === 1 && minor < 1) errors.push('/permissions/play: needs "api": "1.1"');
    const [a, b] = m.minRig.split('.').map(Number);
    if (a < 2 || (a === 2 && b < 2)) errors.push(`/minRig: play needs Worship Rig 2.2.0 or later (it says ${m.minRig})`);
  }
  if (m.permissions && m.permissions.keys !== undefined) {
    // API 1.7 (Rig 2.9, spec/api.md §9.13); what a plugin hears can't leave the Mac
    if (major === 1 && minor < 7) errors.push('/permissions/keys: needs "api": "1.7"');
    if (m.permissions.net !== undefined) errors.push('/permissions/keys: not together with net');
  }
  if (m.permissions && m.permissions.setlist !== undefined) {
    // API 1.1 (Rig 2.2, spec/api.md §9.7): Rig refuses `setlist` in a 1.0 manifest, and a Rig before 2.2 has none
    if (major === 1 && minor < 1) errors.push('/permissions/setlist: needs "api": "1.1"');
    const [a, b] = m.minRig.split('.').map(Number);
    if (a < 2 || (a === 2 && b < 2)) errors.push(`/minRig: setlist needs Worship Rig 2.2.0 or later (it says ${m.minRig})`);
  }
  if (m.kind === 'integration') {
    warnings.push('/kind: integrations are a draft in API 1.0 (Rig runs them from 2.1)');
    const [a, b] = m.minRig.split('.').map(Number);
    if (a < 2 || (a === 2 && b < 1)) {
      warnings.push(`/minRig: ${m.minRig} is below 2.1.0, the first Rig to run integrations`);
    }
  }
  if ((m.permissions && m.permissions.panel !== undefined) || m.panel !== undefined) {
    // API 1.1 (Rig 2.2, spec/api.md §9.6): a tab in Perform's sidebar. Rig refuses `panel` in a 1.0 manifest, the
    // block without the permission and the permission without the block; a Rig before 2.2 has no plugin panels.
    // (A content pack can't ask: the schema refuses both there.)
    const asks = m.permissions && m.permissions.panel !== undefined;
    if (asks && major === 1 && minor < 1) errors.push('/permissions/panel: needs "api": "1.1"');
    if (m.panel !== undefined && !(m.permissions && m.permissions.panel === true)) {
      errors.push('/panel: needs "permissions": { "panel": true }');
    }
    if (asks && m.panel === undefined) errors.push('/permissions/panel: needs a "panel" block');
    const [a, b] = m.minRig.split('.').map(Number);
    if (a < 2 || (a === 2 && b < 2)) errors.push('/minRig: panel needs Worship Rig 2.2.0 or later');
  }
  if ((m.permissions && m.permissions.window !== undefined) || m.window !== undefined) {
    // API 1.2 (Rig 2.3, spec/api.md §9.8): the plugin's own window. The same pairing rules as panel's; sizes out of
    // Rig's range are clamped there, so they are a warning here. (Integrations only: the schema's rule.)
    const asks = m.permissions && m.permissions.window !== undefined;
    if (asks && major === 1 && minor < 2) errors.push('/permissions/window: needs "api": "1.2"');
    if (m.window !== undefined && !(m.permissions && m.permissions.window === true)) {
      errors.push('/window: needs "permissions": { "window": true }');
    }
    if (asks && m.window === undefined) errors.push('/permissions/window: needs a "window" block');
    const [a, b] = m.minRig.split('.').map(Number);
    if (a < 2 || (a === 2 && b < 3)) errors.push('/minRig: window needs Worship Rig 2.3.0 or later');
    const w = m.window || {};
    for (const [k, lo, hi] of [['width', 320, 1600], ['height', 240, 1200], ['minWidth', 320, 1600],
      ['minHeight', 240, 1200]]) {
      if (typeof w[k] === 'number' && (w[k] < lo || w[k] > hi)) {
        warnings.push(`/window/${k}: ${w[k]} is outside ${lo} to ${hi}; Rig clamps it`);
      }
    }
    if (w.minWidth > w.width || w.minHeight > w.height) warnings.push('/window: its least size is above its size');
  }

  if ((m.permissions && m.permissions.sounds !== undefined) || m.sounds !== undefined) {
    // API 1.2 (Rig 2.3, spec/api.md §9.9): recordings. The list is optional (a plugin may play only the user's own).
    const asks = m.permissions && m.permissions.sounds !== undefined;
    if (asks && major === 1 && minor < 2) errors.push('/permissions/sounds: needs "api": "1.2"');
    if (m.sounds !== undefined && !(m.permissions && m.permissions.sounds === true)) {
      errors.push('/sounds: needs "permissions": { "sounds": true }');
    }
    const [a, b] = m.minRig.split('.').map(Number);
    if (a < 2 || (a === 2 && b < 3)) errors.push('/minRig: sounds needs Worship Rig 2.3.0 or later');
    const seen = new Set();
    if (Array.isArray(m.sounds) && m.sounds.length > 32 && major === 1 && minor < 3) {
      errors.push(`/sounds: at most 32 below API 1.3 (it lists ${m.sounds.length})`);
    } else if (Array.isArray(m.sounds) && m.sounds.length > 64 && major === 1 && minor < 6) {
      errors.push(`/sounds: at most 64 below API 1.6 (it lists ${m.sounds.length})`);
    }
    (Array.isArray(m.sounds) ? m.sounds : []).forEach((s, i) => {
      if (seen.has(s.id)) errors.push(`/sounds/${i}/id: "${s.id}" is used twice`);
      seen.add(s.id);
      if (!s.credit) {
        warnings.push(`/sounds/${i}: "${s.id}" has no credit; say who recorded it and under which licence`);
      }
    });
  }

  if (m.soundPack !== undefined) {
    // API 1.6 (Rig 2.8, spec/api.md §9.12). (Integrations only: the schema's rule.)
    const least = m.kind === 'content' ? 7 : 6; // by itself, a sound pack (spec/api.md §9.14), from API 1.7
    if (major === 1 && minor < least) errors.push(`/soundPack: needs "api": "1.${least}"`);
    const why = m.soundPack.url === undefined ? null : soundPackUrlProblem(m.soundPack.url);
    if (why) errors.push(`/soundPack/url: ${why}`);
    if (Array.isArray(m.soundPack.earlier) && m.soundPack.earlier.includes(m.soundPack.files)) {
      errors.push('/soundPack/earlier: has this version\'s own digest');
    }
    if (m.soundPack.url === undefined) {
      warnings.push('/soundPack: no url: it comes only from the folder beside the plugin\'s own, never by itself');
    }
  }

  const settings = Array.isArray(m.settings) ? m.settings : [];
  const byKey = new Map();
  settings.forEach((s, i) => {
    const at = `/settings/${i}`;
    if (byKey.has(s.key)) errors.push(`${at}/key: "${s.key}" is used twice`);
    byKey.set(s.key, s);
    if (s.type === 'number') {
      if (s.min !== undefined && s.max !== undefined && s.min > s.max) errors.push(`${at}: min is above max`);
      if (s.default !== undefined) {
        if (s.min !== undefined && s.default < s.min) errors.push(`${at}/default: below min`);
        if (s.max !== undefined && s.default > s.max) errors.push(`${at}/default: above max`);
      }
    }
    if (s.type === 'choice') {
      const values = s.choices.map((c) => c.value);
      if (new Set(values).size !== values.length) errors.push(`${at}/choices: a value is used twice`);
      if (s.default !== undefined && !values.includes(s.default)) errors.push(`${at}/default: not one of the choices`);
    }
  });

  const defaults = {};
  for (const s of settings) if (Object.hasOwn(s, 'default')) defaults[s.key] = s.default;
  const defaultBytes = Buffer.byteLength(JSON.stringify(defaults), 'utf8');
  if (defaultBytes > SETTINGS_MAX_BYTES) {
    errors.push(`/settings: the defaults come to ${defaultBytes} bytes of JSON; ` +
      `settings may hold ${SETTINGS_MAX_BYTES}`);
  }

  const p = m.permissions || {};
  if (m.kind === 'integration' && Array.isArray(p.net)) {
    p.net.forEach((n, i) => {
      const ref = /^\$setting:(.+)$/.exec(n.host);
      if (!ref) {
        const why = netHostProblem(n.host, n.scope);
        if (why) errors.push(`/permissions/net/${i}/host: ${n.host}: ${why}`);
        return;
      }
      const s = byKey.get(ref[1]);
      if (!s) errors.push(`/permissions/net/${i}/host: no setting "${ref[1]}"`);
      else if (s.type !== 'lan-host' && s.type !== 'text') {
        errors.push(`/permissions/net/${i}/host: setting "${ref[1]}" must be lan-host or text`);
      }
    });
  }
  if (m.kind === 'integration' && Array.isArray(p.exports)) {
    const names = p.exports.map((e) => e.name);
    if (new Set(names).size !== names.length) errors.push('/permissions/exports: a name is used twice');
  }
  if (m.kind === 'importer') {
    const write = p.write || [];
    for (const out of m.importer.outputs) {
      if (!write.includes(out)) errors.push(`/importer/outputs: "${out}" is not in permissions.write`);
    }
  }
  return { errors, warnings };
}

/**
 * Paths (files and folders) that differ from an earlier one only in case: on a case-insensitive disk (APFS's
 * default) they would be the same file. Package names are ASCII, so lowercasing is the whole fold.
 * @param {string[]} paths
 * @returns {string[]} one message per clash
 */
export function caseClashes(paths) {
  const folded = new Map();
  const out = [];
  for (const r of paths) {
    const key = r.toLowerCase();
    if (folded.has(key)) out.push(`${r}: differs from ${folded.get(key)} only in case`);
    else folded.set(key, r);
  }
  return out;
}

/**
 * Every regular file under dir, as sorted '/'-paths. Symlinks are reported, not followed. Names that break the
 * package rules (review N7) are reported in `bad`: __MACOSX, which the host refuses; any path outside the
 * manifest's relPath rule (ASCII, no backslash or control characters, no leading '~', which Rig keeps for its own
 * URLs); and names that differ only in case, which collide on
 * a case-insensitive disk. Dot files and folders (.DS_Store, .git) go in `skipped` and are not walked: a folder install
 * skips them (spec section 3), so validate warns and pack leaves them out; verify refuses them, as a signed plugin
 * must list every file (section 16).
 * @param {string} dir
 * @param {{readdirSync: Function, lstatSync: Function}} [fs] for tests: a case-sensitive fake (APFS is not)
 * @returns {{files: string[], links: string[], bad: string[], skipped: string[]}}
 */
export function listFiles(dir, fs = { readdirSync, lstatSync }) {
  const files = [];
  const links = [];
  const bad = [];
  const skipped = [];
  const seen = [];
  const walk = (rel) => {
    const abs = rel ? join(dir, rel) : dir;
    for (const name of fs.readdirSync(abs).sort()) {
      const r = rel ? `${rel}/${name}` : name;
      if (name === '__MACOSX') {
        bad.push(`${r}: __MACOSX is not allowed in a plugin; delete it`);
        continue;
      }
      if (name.startsWith('.')) {
        // the host skips dot files when it installs a folder, so they are left out here too (spec section 3)
        skipped.push(r);
        continue;
      }
      if (!REL_PATH.test(r) || r.length > REL_PATH_MAX) {
        bad.push(`${JSON.stringify(r)}: file names must be ASCII letters, digits, '_', '-', '.' and spaces, starting ` +
          'with a letter, digit or \'_\'');
        continue;
      }
      seen.push(r);
      const st = fs.lstatSync(join(abs, name));
      if (st.isSymbolicLink()) links.push(r);
      else if (st.isDirectory()) walk(r);
      else if (st.isFile()) files.push(r);
    }
  };
  walk('');
  bad.push(...caseClashes(seen));
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { files, links, bad, skipped };
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

/** Rig's limits on a package (RigPluginFiles): a file and all of them; with `sounds`, a declared sound and all. */
export const PACKAGE_LIMITS = Object.freeze({ file: 32 << 20, total: 64 << 20, sound: 64 << 20, soundTotal: 256 << 20 });

/** What a recording's first bytes say it is, or null. Rig decodes the whole file when it installs the plugin. */
export function sniffSound(b) {
  const at = (i, s) => b.length >= i + s.length && b.toString('latin1', i, i + s.length) === s;
  if ((at(0, 'RIFF') || at(0, 'RF64')) && at(8, 'WAVE')) return 'wav';
  if (at(0, 'FORM') && (at(8, 'AIFF') || at(8, 'AIFC'))) return 'aiff';
  if (at(0, 'caff')) return 'caf';
  if (at(0, 'fLaC')) return 'flac';
  if (at(4, 'ftyp')) return 'm4a';
  if (at(0, 'ID3')) return 'mp3';
  if (b.length > 1 && b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return 'aac';
  if (b.length > 1 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return 'mp3';
  return null;
}

/** Why each declared sound can't be used, and the package's sizes, as Rig would say at install (spec §3, §9.9). */
function packageProblems(manifest, sizes, read) {
  const errors = [];
  if (manifest.kind === 'content') return errors; // no code, and its own installer
  const L = PACKAGE_LIMITS;
  const asks = !!(manifest.permissions && manifest.permissions.sounds === true);
  const declared = new Set(asks && Array.isArray(manifest.sounds) ? manifest.sounds.map((s) => s.file) : []);
  let total = 0;
  for (const [f, n] of sizes) {
    total += n;
    const most = declared.has(f) ? L.sound : L.file;
    if (n > most) errors.push(`${f}: ${(n / 1048576).toFixed(1)} MiB; Rig takes at most ${most >> 20} MiB a file here`);
  }
  const most = declared.size ? L.soundTotal : L.total;
  if (total > most) errors.push(`${(total / 1048576).toFixed(1)} MiB in all; Rig takes at most ${most >> 20} MiB`);
  if (declared.size) {
    const kind = { aif: 'aiff', aiff: 'aiff' };
    manifest.sounds.forEach((s, i) => {
      if (!sizes.has(s.file)) return errors.push(`/sounds/${i}/file: ${s.file} is not a file here`);
      const ext = s.file.split('.').pop().toLowerCase();
      const is = sniffSound(read(s.file));
      if (is !== (kind[ext] || ext) && !(ext === 'aac' && is === 'm4a')) {
        errors.push(`/sounds/${i}/file: ${s.file} is ${is ? `a ${is} file` : 'not a recording Rig can play'}`);
      }
      return undefined;
    });
  }
  return errors;
}

/** API 1.2: what a window page has inline, which Rig's policy (§2: no 'unsafe-inline') doesn't run. */
function inlineInWindow(html, name) {
  const page = html.replace(/<!--[\s\S]*?-->/g, '');
  const out = [];
  const why = "Rig's policy ignores it; move it to a file";
  if ([...page.matchAll(/<script\b([^>]*)>/gi)].some((m) => !/\ssrc\s*=/i.test(m[1]))) {
    out.push(`${name}: an inline <script>: ${why}`);
  }
  if (/<style\b/i.test(page)) out.push(`${name}: a <style>: ${why}`);
  if (/<[a-z][^>]*\sstyle\s*=/i.test(page)) out.push(`${name}: a style="" attribute: ${why}`);
  if (/<[a-z][^>]*\son[a-z]+\s*=/i.test(page)) out.push(`${name}: an on…="" attribute: ${why}`);
  return out;
}

/**
 * Validate a plugin folder, or a lone manifest.json (then the file checks are skipped).
 * @param {string} target
 * @param {{keys?: object, ignoreSignature?: boolean}} [opts] keys: trusted key id → raw public key (base64);
 *   ignoreSignature: don't run verify on a folder that has SIGNATURE.json (sign replaces it)
 * @returns {{ok: boolean, errors: string[], warnings: string[], manifest: object|null, notes: string[]}}
 */
export function validate(target, opts = {}) {
  const errors = [];
  const warnings = [];
  const notes = [];
  const abs = resolve(target);
  if (!existsSync(abs)) return { ok: false, errors: [`${target}: not found`], warnings, notes, manifest: null };
  const isDir = lstatSync(abs).isDirectory();
  const manifestPath = isDir ? join(abs, MANIFEST) : abs;
  if (!existsSync(manifestPath)) return { ok: false, errors: [`no ${MANIFEST}`], warnings, notes, manifest: null };

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    return { ok: false, errors: [`${MANIFEST}: not JSON (${e.message})`], warnings, notes, manifest: null };
  }
  const c = checkManifestAll(manifest);
  errors.push(...c.errors);
  // Rig's own cap (RigPluginManifest.maxBytes, maxBytes16)
  const bytes = statSync(manifestPath).size;
  const roomy = Number(/^1\.(\d+)$/.exec(manifest?.api)?.[1]) >= 6;
  if (bytes > (roomy ? 192 : 64) << 10) {
    errors.push(`${MANIFEST}: ${bytes} bytes; Rig takes at most ${roomy ? '192 KiB' : '64 KiB below API 1.6'}`);
  }
  warnings.push(...c.warnings);
  if (!c.schemaOk) return { ok: false, errors, warnings, notes, manifest };

  if (!isDir) {
    notes.push('a lone manifest: file checks skipped');
  } else {
    const { files, links, bad, skipped } = listFiles(abs);
    for (const l of links) errors.push(`${l}: symlinks are not allowed in a plugin`);
    errors.push(...bad);
    for (const d of skipped) {
      warnings.push(`${d}: dot files are skipped; Rig does not install them and pack leaves them out`);
    }
    if (manifest.entry && !files.includes(manifest.entry)) errors.push(`/entry: ${manifest.entry} is not a file here`);
    if (manifest.window && !files.includes(manifest.window.entry)) {
      errors.push(`/window/entry: ${manifest.window.entry} is not a file here`);
    } else if (manifest.window) {
      warnings.push(...inlineInWindow(readFileSync(join(abs, manifest.window.entry), 'utf8'), manifest.window.entry));
    }
    errors.push(...packageProblems(manifest, new Map(files.map((f) => [f, statSync(join(abs, f)).size])),
      (f) => readFileSync(join(abs, f))));
    if (manifest.content) {
      for (const [k, list] of Object.entries(manifest.content)) {
        list.forEach((folder, i) => {
          const p = join(abs, folder);
          if (!existsSync(p) || !lstatSync(p).isDirectory()) {
            errors.push(`/content/${k}/${i}: ${folder} is not a folder`);
          }
        });
      }
    }
    if (files.includes(SIGNATURE) && !opts.ignoreSignature) {
      const v = verify(abs, opts);
      // verify walks the same files, so leave out what the walk above already reported (review R2-N7)
      errors.push(...v.errors.filter((e) => !errors.includes(e)));
    }
  }
  return { ok: errors.length === 0, errors, warnings, notes, manifest };
}

/** Schema, then checkManifest. */
function checkManifestAll(manifest) {
  const r = manifestSchemaValidator()(manifest);
  if (!r.valid) return { schemaOk: false, errors: formatErrors(r.errors), warnings: [] };
  return { schemaOk: true, ...checkManifest(manifest) };
}

// ---- keys, canonical JSON, signatures ----

/**
 * The public keys Rig pins (raw 32-byte Ed25519, base64). Rig 2.1 installs from its catalogue only what one of these
 * signed. rig-2026-a signs; rig-2026-b is the offline spare. A rotation adds a key here and in the app.
 */
export const PINNED_KEYS = Object.freeze({
  'rig-2026-a': 'x9wp6s0lHl/J1zwWHTNXeSqA3TgPe0kUqlxhe27xA0I=',
  'rig-2026-b': 'p58rGfwuQ66QXeuowsLkQCEdBRIaQNdcYkEHfP9DPJQ=',
});
export const DEFAULT_KEY_ID = 'rig-2026-a';
/** The 12-byte SubjectPublicKeyInfo prefix in front of a raw Ed25519 public key (RFC 8410). */
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');
const KEY_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * Canonical JSON (spec section 16): object keys sorted by UTF-16 code unit at every level, no whitespace, arrays in
 * order, strings and integers written as JSON.stringify writes them; then UTF-8. Only null, booleans, strings,
 * safe integers, arrays and plain objects: anything else throws, so two implementations can't disagree on a float.
 * @param {unknown} v
 * @returns {string}
 */
export function canonicalJSON(v) {
  if (v === null || typeof v === 'boolean' || typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'number') {
    if (!Number.isSafeInteger(v)) throw new Error(`canonical JSON holds integers only, not ${v}`);
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) return `[${v.map(canonicalJSON).join(',')}]`;
  if (typeof v === 'object') {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) throw new Error('canonical JSON holds plain objects only');
    const keys = Object.keys(v).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJSON(v[k])}`).join(',')}}`;
  }
  throw new Error(`canonical JSON cannot hold ${typeof v}`);
}

/**
 * The raw public key (base64 of 32 bytes) of an Ed25519 key object, private or public.
 * @param {import('node:crypto').KeyObject} key
 * @returns {string}
 */
export function rawPublicKey(key) {
  const pub = key.type === 'private' ? createPublicKey(key) : key;
  const der = pub.export({ format: 'der', type: 'spki' });
  if (der.length !== 44 || !der.subarray(0, 12).equals(SPKI_ED25519)) throw new Error('not an Ed25519 key');
  return der.subarray(12).toString('base64');
}

function publicKeyFromRaw(b64) {
  const raw = typeof b64 === 'string' ? Buffer.from(b64, 'base64') : Buffer.alloc(0);
  if (raw.length !== 32 || raw.toString('base64') !== b64) throw new Error('a public key is 32 bytes, in base64');
  return createPublicKey({ key: Buffer.concat([SPKI_ED25519, raw]), format: 'der', type: 'spki' });
}

/**
 * Load an Ed25519 private key from a PEM file (PKCS#8, as `rigp keygen` and `openssl genpkey -algorithm ed25519`
 * write it), or pass a key object through.
 * @param {string|import('node:crypto').KeyObject} key
 * @returns {import('node:crypto').KeyObject}
 */
export function loadPrivateKey(key) {
  if (typeof key !== 'string') {
    if (!key || key.type !== 'private') throw new Error('no private key');
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('not an Ed25519 key');
    return key;
  }
  let k;
  try {
    k = createPrivateKey(readFileSync(key));
  } catch (e) {
    throw new Error(`${basename(key)}: not a private key file (${e.code || e.message})`);
  }
  if (k.asymmetricKeyType !== 'ed25519') throw new Error(`${basename(key)}: not an Ed25519 key`);
  return k;
}

/**
 * The private key, if its public half is the trusted key named keyId; throws otherwise.
 * @param {string|import('node:crypto').KeyObject} key
 * @param {string} keyId
 * @param {object} keys
 */
export function signingKey(key, keyId, keys = PINNED_KEYS) {
  if (typeof keyId !== 'string' || !Object.hasOwn(keys, keyId)) {
    throw new Error(`key id ${JSON.stringify(keyId)} is not a pinned key (pinned: ${Object.keys(keys).join(', ')})`);
  }
  const k = loadPrivateKey(key);
  const raw = rawPublicKey(k);
  if (raw !== keys[keyId]) {
    throw new Error(`this key is not ${keyId}: its public half is ${raw}, and ${keyId}'s is ${keys[keyId]}`);
  }
  return k;
}

/** base64 Ed25519 signature over canonicalJSON(value). */
export function signValue(privateKey, value) {
  return edSign(null, Buffer.from(canonicalJSON(value), 'utf8'), privateKey).toString('base64');
}

/**
 * Why sig is not keyId's signature over canonicalJSON(value), or null when it is.
 * @returns {string|null}
 */
export function signatureProblem(value, keyId, sig, keys = PINNED_KEYS) {
  if (typeof keyId !== 'string' || !Object.hasOwn(keys, keyId)) {
    return `keyId ${JSON.stringify(keyId)} is not a pinned key (pinned: ${Object.keys(keys).join(', ')})`;
  }
  const bytes = typeof sig === 'string' ? Buffer.from(sig, 'base64') : Buffer.alloc(0);
  if (bytes.length !== 64 || bytes.toString('base64') !== sig) return 'sig must be 64 bytes, in base64';
  let text;
  try {
    text = canonicalJSON(value);
  } catch (e) {
    return e.message;
  }
  return edVerify(null, Buffer.from(text, 'utf8'), publicKeyFromRaw(keys[keyId]), bytes) ? null :
    `the signature does not match (${keyId} did not sign this)`;
}

/** A PEM private key block anywhere in the bytes. */
function looksLikePrivateKey(buf) {
  return /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(buf.toString('latin1'));
}

// ---- verify ----

/**
 * The checks verify makes, on any set of files: a folder (verify) or a zip's entries (verifyZip).
 * @param {{files: string[], links: string[], bad: string[], skipped: string[], read: (p: string) => Buffer}} set
 * @param {object} keys
 * @returns {{ok: boolean, errors: string[], manifest: object|null}}
 */
function verifySet({ files, links, bad, skipped, read }, keys) {
  const errors = [];
  if (!files.includes(SIGNATURE)) return { ok: false, errors: [`no ${SIGNATURE}`], manifest: null };
  let sig;
  try {
    sig = JSON.parse(read(SIGNATURE).toString('utf8'));
  } catch (e) {
    return { ok: false, errors: [`${SIGNATURE}: not JSON (${e.message})`], manifest: null };
  }
  if (!sig || typeof sig !== 'object' || Array.isArray(sig)) {
    return { ok: false, errors: [`${SIGNATURE}: not an object`], manifest: null };
  }
  if (sig.alg !== 'ed25519') errors.push(`${SIGNATURE}: alg must be "ed25519"`);
  if (typeof sig.keyId !== 'string' || !sig.keyId) errors.push(`${SIGNATURE}: keyId must be a string`);
  if (typeof sig.sig !== 'string') errors.push(`${SIGNATURE}: sig must be a string`);
  if (!sig.files || typeof sig.files !== 'object' || Array.isArray(sig.files)) {
    errors.push(`${SIGNATURE}: files must be an object of path → sha256`);
    return { ok: false, errors, manifest: null };
  }
  const shapeOk = errors.length === 0;
  for (const l of links) errors.push(`${l}: symlinks are not allowed in a plugin`);
  errors.push(...bad);
  // A signed plugin may hold no file SIGNATURE.json doesn't list, dot files included (spec section 16): Rig 2.1
  // refuses it, so verify does too. Only a 2.0 folder install skips them (review of the spec round).
  for (const d of skipped) errors.push(`${d}: a signed plugin may not hold dot files (Rig refuses unlisted files)`);
  const present = new Set(files);
  let listOk = true;
  for (const [path, hash] of Object.entries(sig.files)) {
    if (path === SIGNATURE) {
      errors.push(`${SIGNATURE} must not list itself`);
      listOk = false;
      continue;
    }
    if (!/^[^/.][^/]*(\/[^/.][^/]*)*$/.test(path) || path.split('/').some((s) => s === '..')) {
      errors.push(`${path}: not a plain relative path`);
      listOk = false;
      continue;
    }
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) {
      errors.push(`${path}: hash must be 64 lowercase hex digits`);
      listOk = false;
      continue;
    }
    if (!present.has(path)) {
      errors.push(`${path}: listed but missing`);
      continue;
    }
    if (sha256(read(path)) !== hash) errors.push(`${path}: hash does not match`);
  }
  // Own keys only: a file named "constructor" or "__proto__" must not pass as listed (review S1).
  if (!Object.hasOwn(sig.files, MANIFEST)) errors.push(`${MANIFEST} is not listed`);
  for (const f of files) {
    if (f !== SIGNATURE && !Object.hasOwn(sig.files, f)) errors.push(`${f}: present but not listed`);
  }
  // The signature covers {id, version, files}, id and version as manifest.json gives them.
  let manifest = null;
  if (present.has(MANIFEST)) {
    try {
      manifest = JSON.parse(read(MANIFEST).toString('utf8'));
    } catch {
      manifest = null;
    }
  }
  const id = manifest && typeof manifest.id === 'string' ? manifest.id : null;
  const version = manifest && typeof manifest.version === 'string' ? manifest.version : null;
  if (present.has(MANIFEST) && (id === null || version === null)) {
    errors.push(`${MANIFEST}: no id and version to check the signature with`);
  }
  if (shapeOk && listOk && id !== null && version !== null) {
    const why = signatureProblem({ id, version, files: sig.files }, sig.keyId, sig.sig, keys);
    if (why) errors.push(`${SIGNATURE}: ${why}`);
  }
  return { ok: errors.length === 0, errors, manifest, keyId: sig.keyId };
}

/**
 * Check a signed plugin folder: SIGNATURE.json lists every file with its SHA-256, no other file is there, and its
 * sig is the Ed25519 signature of a trusted key (the pinned keys by default) over {id, version, files}.
 * @param {string} dir
 * @param {{keys?: object}} [opts]
 * @returns {{ok: boolean, errors: string[]}}
 */
export function verify(dir, { keys = PINNED_KEYS } = {}) {
  const abs = resolve(dir);
  if (!existsSync(join(abs, SIGNATURE))) return { ok: false, errors: [`no ${SIGNATURE}`] };
  const listed = listFiles(abs);
  const r = verifySet({ ...listed, read: (p) => readFileSync(join(abs, p)) }, keys);
  return { ok: r.ok, errors: r.errors, keyId: r.keyId };
}

/**
 * verify, for a plugin zip (the catalogue's download): the same checks on its entries, plus the manifest checks.
 * @param {Buffer} buf
 * @param {{keys?: object}} [opts]
 * @returns {{ok: boolean, errors: string[], warnings: string[], manifest: object|null}}
 */
export function verifyZip(buf, { keys = PINNED_KEYS } = {}) {
  let entries;
  try {
    entries = readZip(buf);
  } catch (e) {
    return { ok: false, errors: [`not a plugin zip: ${e.message}`], warnings: [], manifest: null };
  }
  const files = [];
  const bad = [];
  const skipped = [];
  const data = new Map();
  const folders = new Set();
  for (const { name, data: bytes } of entries) {
    const segs = name.split('/');
    if (segs.includes('__MACOSX')) {
      bad.push(`${name}: __MACOSX is not allowed in a plugin; delete it`);
    } else if (segs.some((s) => s.startsWith('.'))) {
      skipped.push(name);
    } else if (!REL_PATH.test(name) || name.length > REL_PATH_MAX) {
      bad.push(`${JSON.stringify(name)}: not an allowed file name`);
    } else if (data.has(name)) {
      bad.push(`${name}: in the zip twice`);
    } else {
      files.push(name);
      data.set(name, bytes);
      for (let i = 1; i < segs.length; i++) folders.add(segs.slice(0, i).join('/'));
    }
  }
  for (const f of files) if (folders.has(f)) bad.push(`${f}: both a file and a folder`);
  bad.push(...caseClashes([...new Set([...folders, ...files])].sort()));
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const r = verifySet({ files, links: [], bad, skipped, read: (p) => data.get(p) }, keys);
  const errors = [...r.errors];
  const warnings = [];
  if (r.manifest) {
    const c = checkManifestAll(r.manifest);
    errors.push(...c.errors.map((e) => `${MANIFEST}: ${e}`));
    warnings.push(...c.warnings);
    if (c.schemaOk && r.manifest.entry && !data.has(r.manifest.entry)) {
      errors.push(`/entry: ${r.manifest.entry} is not in the zip`);
    }
    if (c.schemaOk && r.manifest.window && !data.has(r.manifest.window.entry)) {
      errors.push(`/window/entry: ${r.manifest.window.entry} is not in the zip`);
    }
    if (c.schemaOk) {
      errors.push(...packageProblems(r.manifest, new Map([...data].map(([f, b]) => [f, b.length])), (f) => data.get(f)));
    }
  }
  return { ok: errors.length === 0, errors, warnings, manifest: r.manifest, files, keyId: r.keyId };
}

// ---- sign ----

/**
 * Sign a plugin folder: validate it, refuse anything verify would refuse (dot files, symlinks, bad names), then
 * write SIGNATURE.json and verify the result. The key must be the trusted key keyId names.
 * @param {string} dir
 * @param {{key: string|import('node:crypto').KeyObject, keyId?: string, keys?: object}} opts key: a PEM path or a
 *   key object
 * @returns {{ok: boolean, errors: string[], warnings: string[], files?: number}}
 */
export function sign(dir, { key, keyId = DEFAULT_KEY_ID, keys = PINNED_KEYS } = {}) {
  const abs = resolve(dir);
  const warnings = [];
  if (!existsSync(abs) || !lstatSync(abs).isDirectory()) return { ok: false, errors: [`${dir}: not a folder`], warnings };
  let priv;
  try {
    if (typeof key === 'string') {
      const rel = relative(abs, resolve(key));
      if (!rel.startsWith('..') && !isAbsolute(rel)) throw new Error('the key file is inside the plugin folder');
      if ((statSync(key).mode & 0o077) !== 0) warnings.push(`${basename(key)}: others can read it; chmod 600 it`);
    }
    priv = signingKey(key, keyId, keys);
  } catch (e) {
    return { ok: false, errors: [e.message], warnings };
  }
  const v = validate(abs, { keys, ignoreSignature: true });
  const errors = [...v.errors];
  warnings.push(...v.warnings.filter((w) => !w.includes('dot files are skipped')));
  if (!v.manifest || errors.length) return { ok: false, errors, warnings };
  const { files, skipped } = listFiles(abs);
  for (const d of skipped) errors.push(`${d}: a dot file can't be signed (Rig refuses unlisted files); delete it`);
  const map = {};
  for (const f of files) {
    if (f === SIGNATURE) continue;
    const bytes = readFileSync(join(abs, f));
    if (looksLikePrivateKey(bytes)) errors.push(`${f}: holds a private key; never ship one`);
    map[f] = sha256(bytes);
  }
  if (errors.length) return { ok: false, errors, warnings };
  const doc = { alg: 'ed25519', keyId, files: map,
    sig: signValue(priv, { id: v.manifest.id, version: v.manifest.version, files: map }) };
  writeFileSync(join(abs, SIGNATURE), `${JSON.stringify(doc, null, 2)}\n`);
  const check = verify(abs, { keys });
  return { ok: check.ok, errors: check.errors, warnings, files: Object.keys(map).length,
    id: v.manifest.id, version: v.manifest.version };
}

// ---- zip (stored, deterministic) ----

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** CRC-32 (IEEE), as zip uses it. */
export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01, the earliest zip date: no clock in the output
const DOS_TIME = 0;
const FLAG_UTF8 = 0x0800;
const UNIX_FILE_0644 = ((0o100644 << 16) >>> 0);

/**
 * Build a zip of the given entries: stored (no compression), in the given order, fixed date, mode 0644, no extra
 * fields. The same inputs always give the same bytes, on any machine and any Node version.
 * @param {Array<{name: string, data: Buffer}>} entries
 * @returns {Buffer}
 */
export function zipStored(entries) {
  if (entries.length > 0xffff) throw new Error('too many files for a zip without zip64');
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    if (data.length >= 0xffffffff || offset >= 0xffffffff) throw new Error('plugin too large for a zip without zip64');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(10, 4); // version needed: 1.0 (stored)
    local.writeUInt16LE(FLAG_UTF8, 6);
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4); // made by: Unix, zip 2.0
    central.writeUInt16LE(10, 6);
    central.writeUInt16LE(FLAG_UTF8, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk
    central.writeUInt16LE(0, 36); // internal attributes
    central.writeUInt32LE(UNIX_FILE_0644, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cdSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, ...centrals, end]);
}

/**
 * Read a zip's entries (stored or deflated; no zip64, encryption or multi-disk), checking each CRC and that the local
 * and central headers agree. Folder entries are left out.
 * @param {Buffer} buf
 * @returns {Array<{name: string, data: Buffer}>}
 */
export function readZip(buf) {
  const MAX_TOTAL = 1024 * 1024 * 1024;
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('no end of central directory');
  if (buf.readUInt16LE(eocd + 4) !== 0 || buf.readUInt16LE(eocd + 6) !== 0) throw new Error('multi-disk zip');
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error('zip64 is not supported');
  const out = [];
  let p = cdOffset;
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const xlen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const nameBuf = buf.subarray(p + 46, p + 46 + nlen);
    const name = nameBuf.toString('utf8');
    p += 46 + nlen + xlen + clen;
    if (flags & 1) throw new Error(`${name}: encrypted`);
    if (lho + 30 > buf.length || buf.readUInt32LE(lho) !== 0x04034b50) throw new Error(`${name}: bad local header`);
    const lnlen = buf.readUInt16LE(lho + 26);
    const lxlen = buf.readUInt16LE(lho + 28);
    if (!buf.subarray(lho + 30, lho + 30 + lnlen).equals(nameBuf)) throw new Error(`${name}: headers disagree`);
    const start = lho + 30 + lnlen + lxlen;
    if (start + csize > buf.length) throw new Error(`${name}: truncated`);
    total += usize;
    if (total > MAX_TOTAL) throw new Error('more than 1 GiB uncompressed');
    const raw = buf.subarray(start, start + csize);
    let data;
    if (method === 0) {
      if (csize !== usize) throw new Error(`${name}: sizes disagree`);
      data = raw;
    } else if (method === 8) {
      data = inflateRawSync(raw, { maxOutputLength: Math.max(usize, 1) });
      if (data.length !== usize) throw new Error(`${name}: sizes disagree`);
    } else {
      throw new Error(`${name}: compression method ${method} is not supported`);
    }
    if (crc32(data) !== crc) throw new Error(`${name}: CRC does not match`);
    if (name.endsWith('/')) {
      if (usize !== 0) throw new Error(`${name}: a folder entry with data`);
      continue;
    }
    out.push({ name, data: Buffer.from(data) });
  }
  return out;
}

/**
 * Validate, then pack a plugin folder into a deterministic zip, files at its root (SIGNATURE.json included when the
 * folder is signed, after verify passes).
 * @param {string} dir
 * @param {string} [out] default ./<id>-<version>.zip
 * @param {{keys?: object}} [opts]
 * @returns {{ok: boolean, errors: string[], warnings: string[], out?: string, sha256?: string, size?: number,
 *   files?: string[], signed?: boolean}}
 */
export function pack(dir, out, opts = {}) {
  const v = validate(dir, opts);
  if (!v.ok) return { ok: false, errors: v.errors, warnings: v.warnings };
  if (!lstatSync(resolve(dir)).isDirectory()) return { ok: false, errors: ['pack needs a folder'], warnings: [] };
  const abs = resolve(dir);
  const { files } = listFiles(abs);
  const entries = files.map((name) => ({ name, data: readFileSync(join(abs, name)) }));
  const zip = zipStored(entries);
  const target = resolve(out || `${v.manifest.id}-${v.manifest.version}.zip`);
  writeFileSync(target, zip);
  return { ok: true, errors: [], warnings: v.warnings, out: target, sha256: sha256(zip), size: zip.length, files,
    signed: files.includes(SIGNATURE) };
}

// ---- catalogue ----

// ---- the sampled sounds that come with a plugin (spec section 9.12)

/** Rig's limits (RigPluginPack): the zip, the files in all, how many, one file, and how many digests in `earlier`. */
export const SOUND_PACK_LIMITS = Object.freeze({ zip: 512 << 20, bytes: 640 << 20, files: 4000, file: 64 << 20, earlier: 64 });
const SOUND_PACK_NAME = new RegExp(MANIFEST_SCHEMA.$defs.soundPack.properties.name.pattern, 'u');
const SOUND_EXT = { wav: 'wav', flac: 'flac', m4a: 'm4a', aac: 'aac', mp3: 'mp3', caf: 'caf', aif: 'aiff', aiff: 'aiff' };
const SOUND_TEXT = ['json', 'md', 'txt'];

/** Why Rig wouldn't download the zip from `url`, or null: a GitHub release asset, and nothing else. */
function soundPackUrlProblem(url) {
  return /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/download\/[^\s/?#]+\/[^\s/?#]+\.zip$/.test(url) ? null
    : 'must be a release asset, https://github.com/<owner>/<repository>/releases/download/<tag>/<file>.zip';
}

/** The digest of a pack: SHA-256 of the canonical JSON of {path: sha256 of the file}. Dot files don't count. */
export function soundPackDigest(files) {
  return sha256(canonicalJSON(Object.fromEntries([...files].map(([name, data]) => [name, sha256(data)]))));
}

/**
 * A folder of sounds, or a zip of one (its only top folder is the pack), and why Rig wouldn't take it.
 * @param {string} from
 * @returns {{errors: string[], notes: string[], name: string, files: Map<string, Buffer>, bytes: number, digest: string|null}}
 */
export function readSoundPack(from) {
  const errors = [];
  const notes = [];
  const files = new Map();
  let name = '';
  const abs = resolve(from);
  if (!existsSync(abs)) return { errors: [`${from}: not found`], notes, name, files, bytes: 0, digest: null };
  if (lstatSync(abs).isDirectory()) {
    name = basename(abs);
    const l = listFiles(abs);
    for (const x of l.links) errors.push(`${x}: a link`);
    errors.push(...l.bad);
    for (const x of l.skipped) notes.push(`${x}: dot files are left out`);
    if (!errors.length) for (const f of l.files) files.set(f, readFileSync(join(abs, f)));
  } else {
    let entries = [];
    try {
      entries = readZip(readFileSync(abs)).filter((e) => !e.name.split('/').some((p) => p.startsWith('.')));
    } catch (e) {
      errors.push(`${from}: ${e.message}`);
    }
    const tops = new Set(entries.map((e) => (e.name.includes('/') ? e.name.split('/')[0] : '')));
    if (entries.length && (tops.size !== 1 || tops.has(''))) errors.push(`${from}: one folder at the top, with everything in it`);
    else for (const e of entries) files.set(e.name.slice(e.name.indexOf('/') + 1), e.data);
    name = [...tops][0] || '';
  }
  const bytes = [...files.values()].reduce((n, b) => n + b.length, 0);
  const L = SOUND_PACK_LIMITS;
  if (!errors.length) {
    if (!SOUND_PACK_NAME.test(name)) errors.push(`the folder's name "${name}": 2 to 64 of A-Z a-z 0-9 space _ . -`);
    if (files.size > L.files) errors.push(`${files.size} files; Rig takes at most ${L.files}`);
    if (bytes > L.bytes) errors.push(`${(bytes / 1048576).toFixed(1)} MiB in all; Rig takes at most ${L.bytes >> 20} MiB`);
    for (const [f, data] of files) {
      const ext = f.includes('.') ? f.split('.').pop().toLowerCase() : '';
      const parts = f.toLowerCase().split('/');
      if (!REL_PATH.test(f) || f.length > REL_PATH_MAX) errors.push(`${f}: a name Rig doesn't take (section 4.3)`);
      else if (parts[0] === 'songs' || f.toLowerCase() === 'pack.json') {
        errors.push(`${f}: that makes it a patch pack; a plugin makes its songs with songs.make`);
      } else if (data.length > L.file) errors.push(`${f}: over ${L.file >> 20} MiB`);
      else if (Object.hasOwn(SOUND_EXT, ext)) {
        const is = sniffSound(data);
        if (is !== SOUND_EXT[ext] && !(ext === 'aac' && is === 'm4a')) errors.push(`${f}: not a${ext === 'aiff' ? 'n' : ''} ${ext} recording`);
      } else if (!SOUND_TEXT.includes(ext)) errors.push(`${f}: only recordings and .json, .md and .txt`);
    }
    errors.push(...caseClashes([...files.keys()]));
    let list = null;
    try {
      list = JSON.parse(files.get(MANIFEST)?.toString('utf8') ?? 'null');
    } catch { /* said below */ }
    if (!list || !Array.isArray(list.instruments) || !list.instruments.length) {
      errors.push(`${MANIFEST}: must list its "instruments" (spec/permissions.md, samples)`);
    }
  }
  return { errors, notes, name, files, bytes, digest: errors.length ? null : soundPackDigest(files) };
}

/**
 * Pack a folder of sampled instruments for the plugin's `soundPack` block.
 * @param {string} dir
 * @param {{version: string, out?: string, url?: string, earlier?: string[]}} opts earlier: digests, or the folders or zips
 *   of the versions before (the last one named is the latest)
 * @returns {{ok: boolean, errors: string[], notes: string[], out?: string, soundPack?: object}}
 */
export function packSounds(dir, { version, out, url, earlier = [] }) {
  const p = readSoundPack(dir);
  const { errors, notes } = p;
  if (!fieldCheck('semver')(version || '').valid) errors.push('--version: the sounds\' own version, semver');
  if (url !== undefined && soundPackUrlProblem(url)) errors.push(`--url ${soundPackUrlProblem(url)}`);
  const before = [];
  for (const e of earlier) {
    if (/^[0-9a-f]{64}$/.test(e)) {
      before.push(e);
      continue;
    }
    // an old pack may be one Rig wouldn't take now (it had songs): only its digest counts
    const o = readSoundPack(e);
    if (!o.files.size) {
      errors.push(...o.errors);
      continue;
    }
    before.push(soundPackDigest(o.files));
    if (errors.length) continue;
    const moved = [...new Set([...p.files.keys(), ...o.files.keys()])]
      .filter((f) => !p.files.has(f) || !o.files.has(f) || !p.files.get(f).equals(o.files.get(f)));
    if (moved.length && moved.every((f) => SOUND_TEXT.includes(f.split('.').pop().toLowerCase()))) {
      notes.push(`${e}: only ${moved.join(', ')} differs. Everybody would download the sounds again for that`);
    }
  }
  const list = [...new Set(before)].filter((d) => d !== p.digest);
  if (before.length !== list.length && before.includes(p.digest)) notes.push('these are the same files as one of --earlier: keep that version');
  if (list.length > SOUND_PACK_LIMITS.earlier) errors.push(`--earlier: at most ${SOUND_PACK_LIMITS.earlier}`);
  if (errors.length) return { ok: false, errors, notes };
  const zip = zipStored([...p.files].map(([f, data]) => ({ name: `${p.name}/${f}`, data })));
  if (zip.length > SOUND_PACK_LIMITS.zip) return { ok: false, errors: [`the zip is over ${SOUND_PACK_LIMITS.zip >> 20} MiB`], notes };
  // no spaces: GitHub would rename the asset
  const target = resolve(out || `${p.name.replace(/ /g, '-')}-${version}.zip`);
  writeFileSync(target, zip);
  return { ok: true, errors, notes, out: target, soundPack: { name: p.name, version, files: p.digest, bytes: p.bytes,
    ...(list.length ? { earlier: list } : {}), ...(url ? { url } : {}), sha256: sha256(zip), size: zip.length } };
}

/** Is `sounds` (a folder or a zip) what the plugin in `dir` names? */
export function checkSounds(dir, sounds, opts = {}) {
  const v = validate(dir, opts);
  if (!v.manifest || !v.ok) return { ok: false, errors: v.errors, notes: [] };
  const s = v.manifest.soundPack;
  if (!s) return { ok: false, errors: ['the manifest has no soundPack'], notes: [] };
  const p = readSoundPack(sounds);
  const { errors, notes } = p;
  if (!errors.length) {
    if (p.name !== s.name) errors.push(`/soundPack/name: ${s.name}, the folder is ${p.name}`);
    if (p.digest !== s.files) errors.push(`/soundPack/files: these files are ${p.digest}`);
    if (p.bytes !== s.bytes) errors.push(`/soundPack/bytes: these files are ${p.bytes}`);
    if (statSync(resolve(sounds)).isFile() && s.url) {
      const b = readFileSync(resolve(sounds));
      if (b.length !== s.size) errors.push(`/soundPack/size: this zip is ${b.length}`);
      if (sha256(b) !== s.sha256) errors.push(`/soundPack/sha256: this zip is ${sha256(b)}`);
    }
  }
  return { ok: !errors.length, errors, notes, soundPack: s };
}

/** Where Rig 2.1 fetches the catalogue (spec section 19). */
export const CATALOGUE_URL = 'https://ryanmye.github.io/worship-rig/plugins/index.json';
const KINDS = ['importer', 'integration', 'content'];
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
let fieldChecks = null;
function fieldCheck(def) {
  if (!fieldChecks) {
    fieldChecks = {};
    for (const d of ['id', 'semver', 'rigVersion']) fieldChecks[d] = compile(MANIFEST_SCHEMA, { entry: `#/$defs/${d}` });
  }
  return fieldChecks[def];
}

/** Semver precedence: -1, 0 or 1 (build metadata ignored). */
export function compareSemver(a, b) {
  const split = (v) => {
    const [core, pre] = v.split('+')[0].split(/-(.*)/s);
    return { core: core.split('.').map(Number), pre: pre === undefined ? null : pre.split('.') };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] < y.core[i] ? -1 : 1;
  if (x.pre === null || y.pre === null) return x.pre === y.pre ? 0 : x.pre === null ? 1 : -1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^[0-9]+$/.test(p);
    const qn = /^[0-9]+$/.test(q);
    if (pn && qn) return Number(p) < Number(q) ? -1 : 1;
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

const TOPIC_WORDS = {
  song: 'the current song', setlist: 'the set list', snapshot: 'the playing snapshot', transport: 'the transport',
  lock: 'the lock state', 'library.index': 'your library\'s song list', 'library.charts': 'your charts',
};
function andList(items) {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/**
 * A short permissions summary for the catalogue's Available list (Rig's permission sheet still shows every line at
 * install).
 * @param {object} m manifest
 * @returns {string[]}
 */
export function summarizePermissions(m) {
  const p = (m && m.permissions) || {};
  const out = [];
  const reads = (p.read || []).filter((r) => typeof r === 'string');
  const picks = (p.read || []).filter((r) => r && typeof r === 'object');
  if (reads.length) out.push(`Sees ${andList(reads.map((r) => TOPIC_WORDS[r] || r))}`);
  if (picks.length) out.push('Reads files or folders you pick');
  if ((p.write || []).length) out.push(`Adds ${andList(p.write)} to your library`);
  if (p.convert === true) out.push('Converts audio');
  const actions = p.actions || [];
  if (actions.length) out.push(`Controls Rig (${actions.length} action${actions.length === 1 ? '' : 's'})`);
  const net = p.net || [];
  if (net.some((n) => n.scope === 'lan')) out.push('Connects to a device on your local network');
  const internet = [...new Set(net.filter((n) => n.scope === 'internet').map((n) => n.host))];
  if (internet.length) out.push(`Connects to the internet: ${andList(internet)}`);
  const ex = p.exports || [];
  if (ex.length) out.push(`Adds ${ex.length} control${ex.length === 1 ? '' : 's'} to MIDI Learn and pedals`);
  if (p.panel === true) out.push('Adds a tab to Perform\'s sidebar');
  if (p.window === true) out.push('Opens its own window');
  if (p.sounds === true) out.push('Plays its own sounds, and sounds you add to it');
  if (p.notify === true) out.push('Shows short messages in Rig');
  if (p.play === true) out.push('Plays notes on your instruments (stops when you play or press Panic)');
  if (p.keys === true) out.push('Hears the notes you play, while it listens (not the sound; it can’t go online)');
  if (p.setlist === true) out.push('Builds setlists from your library and sets those songs\' keys');
  if (p.songs === true) out.push('Adds its own songs to your library, and sees which instruments you have');
  if (!out.length && m.kind !== 'content') out.push('Asks for no permissions');
  return out;
}

/**
 * Every problem with a catalogue: its shape, and its sig against the trusted keys.
 * @param {object} cat
 * @param {{keys?: object}} [opts]
 * @returns {string[]}
 */
/** The catalogue's entries, the sound packs too. */
const listed = (cat) => [...cat.plugins, ...(Array.isArray(cat.packs) ? cat.packs : [])];
const isPack = (m) => m.kind === 'content' && m.soundPack !== undefined;

export function catalogueErrors(cat, { keys = PINNED_KEYS } = {}) {
  const errors = [];
  if (!cat || typeof cat !== 'object' || Array.isArray(cat)) return ['the catalogue is not an object'];
  if (!Number.isSafeInteger(cat.seq) || cat.seq < 1) errors.push('seq must be an integer of 1 or more');
  if (typeof cat.generated !== 'string' || !ISO_UTC.test(cat.generated) || Number.isNaN(Date.parse(cat.generated))) {
    errors.push('generated must be an ISO 8601 UTC time');
  }
  if (typeof cat.keyId !== 'string' || !cat.keyId) errors.push('keyId must be a string');
  if (typeof cat.sig !== 'string') errors.push('sig must be a string');
  const plugins = Array.isArray(cat.plugins) ? cat.plugins : (errors.push('plugins must be an array'), []);
  const revoked = Array.isArray(cat.revoked) ? cat.revoked : (errors.push('revoked must be an array'), []);
  const packs = cat.packs === undefined ? [] : Array.isArray(cat.packs) ? cat.packs : (errors.push('packs must be an array'), []);
  const ids = new Set();
  [...plugins, ...packs].forEach((e, k) => {
    const pack = k >= plugins.length;
    const at = pack ? `packs[${k - plugins.length}]` : `plugins[${k}]`;
    if (!e || typeof e !== 'object' || Array.isArray(e)) {
      errors.push(`${at}: not an object`);
      return;
    }
    if (typeof e.id !== 'string' || !fieldCheck('id')(e.id).valid) errors.push(`${at}.id: not a plugin id`);
    else if (ids.has(e.id)) errors.push(`${at}.id: ${e.id} is listed twice`);
    else ids.add(e.id);
    if (typeof e.name !== 'string' || !e.name) errors.push(`${at}.name: must be a string`);
    if (typeof e.description !== 'string') errors.push(`${at}.description: must be a string`);
    if (!KINDS.includes(e.kind)) errors.push(`${at}.kind: must be one of ${KINDS.join(', ')}`);
    errors.push(...releaseErrors(e, at), ...laterErrors(e, at));
    if (pack !== isPack(e)) errors.push(pack ? `${at}: a sound pack is kind content, with its soundPack` : `${at}: a sound pack belongs in packs`);
    if (pack && (e.group !== undefined || e.label !== undefined) && !(typeof e.group === 'string'
      && /^[a-z0-9][a-z0-9-]{0,31}$/.test(e.group) && typeof e.label === 'string' && e.label && [...e.label].length <= 24)) {
      errors.push(`${at}: group (a-z 0-9 -, at most 32) and label (at most 24 characters) go together`);
    }
  });
  const revokedIds = new Set();
  revoked.forEach((r, i) => {
    const at = `revoked[${i}]`;
    if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !Array.isArray(r.versions) || !r.versions.length ||
      !r.versions.every((v) => typeof v === 'string')) {
      errors.push(`${at}: must be {id, versions: [strings]}`);
      return;
    }
    if (revokedIds.has(r.id)) errors.push(`${at}: ${r.id} is listed twice`);
    revokedIds.add(r.id);
    if (new Set(r.versions).size !== r.versions.length) errors.push(`${at}: a version is listed twice`);
    const live = [...plugins, ...packs].find((e) => e && e.id === r.id);
    for (const x of live ? releasesOf(live) : []) {
      if (x && r.versions.includes(x.version)) errors.push(`plugins: ${r.id} ${x.version} is revoked`);
    }
  });
  if (errors.length) return errors;
  const { sig, ...signed } = cat;
  const why = signatureProblem(signed, cat.keyId, sig, keys);
  if (why) errors.push(`sig: ${why}`);
  return errors;
}

/** The most releases an entry's `newer` may hold (spec section 19). */
export const MAX_NEWER = 8;

/** Problems with an entry's `soundPack` {name, version, size}: what Rig says comes with it (Rig 2.8, spec §9.12). */
function packErrors(p, at) {
  if (p === undefined) return [];
  const ok = p && typeof p === 'object' && typeof p.name === 'string' && SOUND_PACK_NAME.test(p.name) &&
    typeof p.version === 'string' && fieldCheck('semver')(p.version).valid && Number.isSafeInteger(p.size) &&
    p.size >= 1 && p.size <= SOUND_PACK_LIMITS.zip;
  return ok ? [] : [`${at}.soundPack: must be {name, version, size}`];
}

/** Problems with the fields each release has of its own: an entry's, or one of its `newer`. */
function releaseErrors(e, at) {
  const errors = [];
  if (typeof e.version !== 'string' || !fieldCheck('semver')(e.version).valid) errors.push(`${at}.version: not semver`);
  if (typeof e.minRig !== 'string' || !fieldCheck('rigVersion')(e.minRig).valid) {
    errors.push(`${at}.minRig: not MAJOR.MINOR.PATCH`);
  }
  const z = e.zip;
  if (!z || typeof z !== 'object' || Array.isArray(z)) {
    errors.push(`${at}.zip: must be {url, sha256, size}`);
  } else {
    if (typeof z.url !== 'string' || !/^https:\/\/[^\s/]+\/\S+\.zip$/.test(z.url)) {
      errors.push(`${at}.zip.url: must be an https URL of a .zip`);
    }
    if (typeof z.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(z.sha256)) {
      errors.push(`${at}.zip.sha256: must be 64 lowercase hex digits`);
    }
    if (!Number.isSafeInteger(z.size) || z.size < 1) errors.push(`${at}.zip.size: must be a positive integer`);
  }
  if (e.permissionsSummary !== undefined && (!Array.isArray(e.permissionsSummary) ||
    !e.permissionsSummary.every((s) => typeof s === 'string'))) {
    errors.push(`${at}.permissionsSummary: must be an array of strings`);
  }
  errors.push(...packErrors(e.soundPack, at));
  return errors;
}

/**
 * Problems with an entry's `newer` (Rig 2.2) and `large` (Rig 2.8): each release checked like the entry, its zip small
 * enough for the Rigs that read that list, then the order: version and minRig both go up from the entry through both, so
 * every release is the newest for some Rig.
 */
function laterErrors(e, at) {
  const errors = [];
  if (e.zip && e.zip.size > CATALOGUE_ZIP_MAX) errors.push(`${at}.zip.size: over ${CATALOGUE_ZIP_MAX >> 20} MiB; only \`large\` may hold it`);
  const where = new Map([[e, at]]);
  for (const list of ['newer', 'large']) {
    if (e[list] === undefined) continue;
    if (!Array.isArray(e[list])) return [...errors, `${at}.${list}: must be an array`];
    if (e[list].length > MAX_NEWER) errors.push(`${at}.${list}: at most ${MAX_NEWER} releases, not ${e[list].length}`);
    e[list].forEach((r, i) => {
      const here = `${at}.${list}[${i}]`;
      if (!r || typeof r !== 'object' || Array.isArray(r)) {
        errors.push(`${here}: not an object`);
        return;
      }
      where.set(r, here);
      if (r.description !== undefined && typeof r.description !== 'string') {
        errors.push(`${here}.description: must be a string`);
      }
      const mine = releaseErrors(r, here);
      errors.push(...mine);
      if (mine.length) return;
      const most = list === 'large' ? CATALOGUE_LARGE_MAX : CATALOGUE_ZIP_MAX;
      if (r.zip.size > most) errors.push(`${here}.zip.size: over ${most >> 20} MiB`);
      if (list === 'large' && compareSemver(r.minRig, LARGE_MIN_RIG) < 0) {
        errors.push(`${here}: only Worship Rig ${LARGE_MIN_RIG} and later read \`large\` (its minRig is ${r.minRig})`);
      }
    });
  }
  if (errors.length || releaseErrors(e, at).length) return errors;
  releasesOf(e).forEach((r, i, all) => {
    if (!i) return;
    const p = all[i - 1];
    const here = where.get(r);
    if (compareSemver(r.version, p.version) <= 0) errors.push(`${here}: ${r.version} must be above ${p.version}`);
    if (compareSemver(r.minRig, p.minRig) <= 0) {
      errors.push(`${here}: minRig ${r.minRig} must be above ${p.version}'s ${p.minRig}`);
    }
  });
  return errors;
}

/** A catalogue as written to disk: fields in a fixed order, two-space JSON, a final newline. */
function catalogueText(cat) {
  // known fields first, in the spec's order; any others kept after them, as the signature covers them too
  const zipText = ({ url, sha256: hash, size, ...more }) => ({ url, sha256: hash, size, ...more });
  const release = ({ version, minRig, description, zip, permissionsSummary, ...more }) => ({ version, minRig,
    ...(description !== undefined ? { description } : {}), zip: zipText(zip),
    ...(permissionsSummary !== undefined ? { permissionsSummary } : {}), ...more });
  const entry = ({ id, name, version, minRig, description, kind, zip, permissionsSummary, newer, large, ...more }) => (
    { id, name, version, minRig, description, kind, zip: zipText(zip),
      ...(permissionsSummary !== undefined ? { permissionsSummary } : {}),
      ...(newer !== undefined ? { newer: newer.map(release) } : {}),
      ...(large !== undefined ? { large: large.map(release) } : {}), ...more });
  const { seq, generated, keyId, plugins, packs, revoked, sig, ...rest } = cat;
  return `${JSON.stringify({ seq, generated, keyId, plugins: plugins.map(entry), ...(packs ? { packs: packs.map(entry) } : {}), revoked, ...rest, sig }, null, 2)}\n`;
}

/**
 * Load a catalogue (a missing file is an empty one), apply change, then bump seq, set generated and the signer's
 * keyId, sign, check and write it. An existing catalogue must verify first.
 * @param {string} indexPath
 * @param {{key: string|object, keyId?: string, keys?: object, now?: Date}} opts
 * @param {(cat: object) => string[]} change returns notes; throws to refuse
 * @returns {{ok: boolean, errors: string[], notes: string[], catalogue?: object}}
 */
export function updateCatalogue(indexPath, { key, keyId = DEFAULT_KEY_ID, keys = PINNED_KEYS, now = new Date() },
  change) {
  let priv;
  try {
    priv = signingKey(key, keyId, keys);
  } catch (e) {
    return { ok: false, errors: [e.message], notes: [] };
  }
  let cat = { seq: 0, generated: '', keyId, plugins: [], revoked: [] };
  if (existsSync(indexPath)) {
    try {
      cat = JSON.parse(readFileSync(indexPath, 'utf8'));
    } catch (e) {
      return { ok: false, errors: [`${basename(indexPath)}: not JSON (${e.message})`], notes: [] };
    }
    const errs = catalogueErrors(cat, { keys });
    if (errs.length) {
      return { ok: false, errors: [`the current catalogue does not verify; fix it first:`, ...errs], notes: [] };
    }
  }
  let notes;
  try {
    notes = change(cat) || [];
  } catch (e) {
    return { ok: false, errors: [e.message], notes: [] };
  }
  cat.plugins.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  cat.revoked.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  delete cat.sig;
  cat.seq += 1;
  cat.generated = now.toISOString();
  cat.keyId = keyId;
  cat.sig = signValue(priv, Object.fromEntries(Object.entries(cat).filter(([k]) => k !== 'sig')));
  const text = catalogueText(cat);
  const errs = catalogueErrors(JSON.parse(text), { keys });
  if (errs.length) return { ok: false, errors: errs, notes };
  mkdirSync(dirname(resolve(indexPath)), { recursive: true });
  const tmp = `${resolve(indexPath)}.tmp-${process.pid}`;
  writeFileSync(tmp, text);
  renameSync(tmp, resolve(indexPath));
  return { ok: true, errors: [], notes, catalogue: JSON.parse(text) };
}

/** An entry's releases, the oldest first: its own fields, then its `newer` and `large` together by version. */
function releasesOf(entry) {
  const later = [...(Array.isArray(entry.newer) ? entry.newer : []), ...(Array.isArray(entry.large) ? entry.large : [])];
  return [entry, ...later.sort((a, b) => (a && b ? compareSemver(a.version, b.version) : 0))];
}

/**
 * The entry of `releases` (oldest first): the first one's fields are the entry's own, the rest its `newer`, or its `large`
 * when their zip is over what Rig 2.2 takes.
 */
function entryOf({ id, name, kind, description }, releases) {
  const strip = ({ id: i, name: n, kind: k, newer: a, large: b, ...r }) => r;
  const [first, ...rest] = releases.map(strip);
  const [newer, large] = [false, true].map((big) => rest.filter((r) => (r.zip.size > CATALOGUE_ZIP_MAX) === big));
  return { id, name, kind, ...first, description: first.description ?? description,
    ...(newer.length ? { newer } : {}), ...(large.length ? { large } : {}) };
}

/** One line on which release each Rig gets, for an entry with `newer`; none for a plain one. */
function releaseLines(entry) {
  const all = releasesOf(entry);
  const each = all.map((r) => `${r.version} for Rig ${r.minRig} and later`).join(', ');
  return all.length < 2 ? [] : [`${entry.id}: ${each} (Rig 2.1 sees only ${entry.version})`];
}

/**
 * The largest zip a catalogue may list. Rig 2.3 takes 264 MiB (a plugin with `sounds`), but Rig 2.2 and earlier refuse the
 * whole catalogue for one entry over this, every other plugin and every withdrawal in it included.
 */
export const CATALOGUE_ZIP_MAX = 72 << 20;
/**
 * The largest zip in an entry's `large` list, which only Rig 2.8 and later read; the others keep the entry and its `newer`.
 * Rig itself takes 264 MiB: this is what somebody should have to download for a plugin.
 */
export const CATALOGUE_LARGE_MAX = 160 << 20;
export const LARGE_MIN_RIG = '2.8.0';

/**
 * Add a release of a plugin to the catalogue, from its signed zip and the zip's URL (spec section 19). It takes the
 * place of every older release that needs the same Rig or a later one. An older release for earlier Rigs stays: the
 * oldest is the entry itself, the others are in its `newer`.
 * @param {string} indexPath
 * @param {{zip: string, url: string, summary?: string[]|null, key: string|object, keyId?: string, keys?: object,
 *   now?: Date}} opts summary: null leaves permissionsSummary out; undefined makes one from the manifest
 */
export function catalogueAdd(indexPath, opts) {
  const { zip, url, summary, keys = PINNED_KEYS } = opts;
  let buf;
  try {
    buf = readFileSync(zip);
  } catch (e) {
    return { ok: false, errors: [`${zip}: ${e.code || e.message}`], notes: [] };
  }
  const mib = `${basename(zip)}: ${(buf.length / 1048576).toFixed(1)} MiB`;
  const big = buf.length > CATALOGUE_ZIP_MAX;
  if (buf.length > CATALOGUE_LARGE_MAX) {
    return { ok: false, errors: [`${mib}; the catalogue takes at most ${CATALOGUE_LARGE_MAX >> 20} MiB`], notes: [] };
  }
  const v = verifyZip(buf, { keys });
  if (!v.ok) return { ok: false, errors: [`${basename(zip)}:`, ...v.errors], notes: [] };
  const m = v.manifest;
  if (big && compareSemver(m.minRig, LARGE_MIN_RIG) < 0) {
    return { ok: false, errors: [`${mib}. Rig 2.2 and earlier refuse a whole catalogue that lists a zip over `
      + `${CATALOGUE_ZIP_MAX >> 20} MiB; a larger one needs "minRig": "${LARGE_MIN_RIG}" (it says ${m.minRig})`], notes: [] };
  }
  const fileName = `${m.id}-${m.version}.zip`;
  if (typeof url !== 'string' || !/^https:\/\/[^\s/]+\/\S+$/.test(url)) {
    return { ok: false, errors: ['--url must be an https URL'], notes: [] };
  }
  if (!url.endsWith(`/${fileName}`)) return { ok: false, errors: [`--url must end in /${fileName}`], notes: [] };
  const entry = { id: m.id, name: m.name, version: m.version, minRig: m.minRig, description: m.description || '',
    kind: m.kind, zip: { url, sha256: sha256(buf), size: buf.length } };
  if (m.soundPack) {
    if (!m.soundPack.url) return { ok: false, errors: ['its soundPack has no url: nobody would get its sounds'], notes: [] };
    entry.soundPack = { name: m.soundPack.name, version: m.soundPack.version, size: m.soundPack.size };
  }
  const lines = summary === undefined ? summarizePermissions(m) : summary;
  if (lines && lines.length) entry.permissionsSummary = lines;
  return updateCatalogue(indexPath, opts, (cat) => {
    const r = cat.revoked.find((x) => x.id === m.id);
    if (r && r.versions.includes(m.version)) throw new Error(`${m.id} ${m.version} is revoked`);
    // a sound pack: a list of its own, in the order they were added (that is the order in Settings)
    const old = listed(cat).find((x) => x.id === m.id);
    const home = isPack(m) ? (cat.packs ||= []) : cat.plugins;
    if (old && !home.includes(old)) throw new Error(`${m.id} is listed as ${isPack(old) ? 'a sound pack' : 'a plugin'}`);
    const shelf = { group: opts.group ?? old?.group, label: opts.label ?? old?.label };
    if (!isPack(m) && (opts.group !== undefined || opts.label !== undefined)) throw new Error('--group and --label are a sound pack\'s');
    const put = (e) => {
      const { group: g, label: l, ...rest } = e;
      return shelf.group === undefined && shelf.label === undefined ? rest : { ...rest, ...shelf };
    };
    // the first release is the entry itself, which every Rig reads
    const first = `${mib}. The catalogue needs a release of ${m.id} of at most ${CATALOGUE_ZIP_MAX >> 20} MiB beside it, `
      + 'for the Rigs before ' + LARGE_MIN_RIG;
    if (!old && big) throw new Error(first);
    if (!old) {
      home.push(put(entry));
      return [`${m.id} ${m.version}: added${isPack(m) ? ' to the sound packs' : ''}`];
    }
    const releases = releasesOf(old);
    const same = releases.find((x) => compareSemver(x.version, m.version) === 0);
    if (same && same.zip.sha256 !== entry.zip.sha256) {
      throw new Error(`${m.id} ${m.version} is already listed with other bytes; publish a new version`);
    }
    // a newer one that runs on every Rig this one does: this one would never be picked
    const above = releases.find((x) => compareSemver(x.version, m.version) > 0 &&
      compareSemver(x.minRig, m.minRig) <= 0);
    if (above) throw new Error(`${m.id}: the catalogue has ${above.version}, newer than ${m.version}`);
    const gone = releases.filter((x) => x === same || (compareSemver(x.version, m.version) < 0 &&
      compareSemver(x.minRig, m.minRig) >= 0));
    const list = [...releases.filter((x) => !gone.includes(x)), entry]
      .sort((a, b) => compareSemver(a.version, b.version));
    if (list.length > 1 && old.kind !== m.kind) { // an entry has one kind for all its releases
      throw new Error(`${m.id}: ${old.version} is listed as ${old.kind}, not ${m.kind}`);
    }
    if (list[0].zip.size > CATALOGUE_ZIP_MAX) throw new Error(first);
    // one entry, one name: the newest release's
    const next = entryOf({ ...old, name: list.at(-1) === entry ? m.name : old.name, kind: m.kind }, list);
    home.splice(home.indexOf(old), 1, put(next));
    const what = same ? `${m.id} ${m.version}: entry refreshed`
      : gone.length ? `${m.id}: ${gone.map((x) => x.version).join(', ')} → ${m.version}`
        : `${m.id} ${m.version}: added for Rig ${m.minRig} and later`;
    return [what, ...releaseLines(next)];
  });
}

/**
 * Revoke versions of a plugin. A listed release at a revoked version is taken out; the oldest one left is then the
 * entry, and with none left the entry goes.
 * @param {string} indexPath
 * @param {{id: string, versions: string[], key: string|object, keyId?: string, keys?: object, now?: Date}} opts
 */
export function catalogueRevoke(indexPath, opts) {
  const { id, versions } = opts;
  if (typeof id !== 'string' || !fieldCheck('id')(id).valid) return { ok: false, errors: ['--id: not a plugin id'], notes: [] };
  if (!Array.isArray(versions) || !versions.length || !versions.every((v) => fieldCheck('semver')(v).valid)) {
    return { ok: false, errors: ['--version: give one or more semver versions'], notes: [] };
  }
  return updateCatalogue(indexPath, opts, (cat) => {
    const notes = [];
    let r = cat.revoked.find((x) => x.id === id);
    if (!r) {
      r = { id, versions: [] };
      cat.revoked.push(r);
    }
    r.versions = [...new Set([...r.versions, ...versions])].sort(compareSemver);
    notes.push(`${id}: revoked ${versions.join(', ')}`);
    const live = listed(cat).find((x) => x.id === id);
    const home = live && !cat.plugins.includes(live) ? cat.packs : cat.plugins;
    const all = live ? releasesOf(live) : [];
    let left = all.filter((x) => !r.versions.includes(x.version));
    if (left.length && left[0].zip.size > CATALOGUE_ZIP_MAX) left = []; // a large one can't be the entry by itself
    if (left.length < all.length) {
      home.splice(home.indexOf(live), 1, ...(left.length ? [entryOf(live, left)] : []));
      const out = all.filter((x) => !left.includes(x)).map((x) => x.version).join(', ');
      notes.push(left.length
        ? `${id} ${out} is no longer listed; ${left.map((x) => `${x.version} (Rig ${x.minRig})`).join(', ')} still is`
        : `${id} ${out} is no longer listed; add a fixed version to list it again`);
    }
    return notes;
  });
}

/** Re-sign the catalogue as it is (seq + 1, a new generated time). */
export function catalogueSign(indexPath, opts) {
  return updateCatalogue(indexPath, opts, () => ['re-signed']);
}

// ---- keygen ----

/**
 * Make a new Ed25519 key pair: <outDir>/private.pem (PKCS#8, mode 600) and <outDir>/public.txt (raw, base64).
 * Refuses to overwrite, and refuses a folder inside a git work tree.
 * @param {string} outDir
 * @param {string} keyId
 * @returns {{ok: boolean, errors: string[], publicKey?: string, privatePath?: string, publicPath?: string}}
 */
export function keygen(outDir, keyId) {
  if (typeof keyId !== 'string' || !KEY_ID.test(keyId)) {
    return { ok: false, errors: ['key id: letters, digits, ".", "_" and "-", e.g. rig-2027-a'] };
  }
  const abs = resolve(outDir);
  for (let d = abs; ; d = dirname(d)) {
    if (existsSync(join(d, '.git'))) return { ok: false, errors: [`${outDir} is inside a git work tree; keep keys out of repositories`] };
    if (dirname(d) === d) break;
  }
  const privatePath = join(abs, 'private.pem');
  const publicPath = join(abs, 'public.txt');
  for (const f of [privatePath, publicPath]) if (existsSync(f)) return { ok: false, errors: [`${f} exists; not overwritten`] };
  mkdirSync(abs, { recursive: true, mode: 0o700 });
  const { privateKey } = generateKeyPairSync('ed25519');
  const publicKey = rawPublicKey(privateKey);
  writeFileSync(privatePath, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600, flag: 'wx' });
  writeFileSync(publicPath, `${keyId} ${publicKey}\n`, { mode: 0o644, flag: 'wx' });
  return { ok: true, errors: [], publicKey, privatePath, publicPath };
}

// ---- CLI ----

function usage() {
  return [
    'usage: rigp validate <dir | manifest.json>',
    '       rigp sign <dir> --key <private.pem> [--key-id rig-2026-a]',
    '       rigp verify <dir | plugin.zip>',
    '       rigp pack <dir> [-o out.zip]',
    '       rigp sounds pack <folder> --version <v> [--url <https://github.com/…zip>] [--earlier <digest | folder | zip>]... [-o out.zip]',
    '       rigp sounds check <dir> <folder | zip>',
    '       rigp catalogue add    --index <index.json> --key <pem> --zip <plugin.zip> --url <https://…/id-ver.zip>',
    '                             [--summary <line>]... [--no-summary] [--group <id> --label <text>] (a sound pack\'s sizes)',
    '       rigp catalogue revoke --index <index.json> --key <pem> --id <plugin id> --version <v> [--version <v>]...',
    '       rigp catalogue sign   --index <index.json> --key <pem>',
    '       rigp catalogue verify <index.json>',
    '       rigp keygen <out-dir> <key-id>',
    'options: --key-id <id> names the signing key (default rig-2026-a); --trust <id>=<base64 public key> adds a',
    '         key for this run only, for tests (Rig trusts only its pinned keys)',
  ].join('\n');
}

const FLAGS = { '--key': 1, '--key-id': 1, '--trust': 'many', '-o': 1, '--index': 1, '--zip': 1, '--url': 1,
  '--summary': 'many', '--no-summary': 0, '--id': 1, '--version': 'many', '--earlier': 'many', '--group': 1, '--label': 1 };

function parseArgs(args) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('-')) {
      pos.push(a);
      continue;
    }
    if (!Object.hasOwn(FLAGS, a)) throw new Error(`unknown option ${a}`);
    if (FLAGS[a] === 0) {
      opt[a] = true;
      continue;
    }
    const val = args[++i];
    if (val === undefined) throw new Error(`${a} needs a value`);
    if (FLAGS[a] === 'many') (opt[a] ||= []).push(val);
    else if (Object.hasOwn(opt, a)) throw new Error(`${a} given twice`);
    else opt[a] = val;
  }
  const keys = { ...PINNED_KEYS };
  for (const t of opt['--trust'] || []) {
    const m = /^([^=]+)=(.+)$/.exec(t);
    if (!m) throw new Error('--trust takes <key id>=<base64 public key>');
    publicKeyFromRaw(m[2]);
    keys[m[1]] = m[2];
  }
  return { pos, opt, keys };
}

/**
 * Run the CLI.
 * @param {string[]} argv arguments after the script
 * @param {{log: Function, error: Function}} [io]
 * @returns {number} exit code
 */
export function main(argv, io = console) {
  const [cmd, ...args] = argv;
  let pos;
  let opt;
  let keys;
  try {
    ({ pos, opt, keys } = parseArgs(args));
  } catch (e) {
    io.error(`${e.message}\n${usage()}`);
    return 2;
  }
  const bad = () => {
    io.error(usage());
    return 2;
  };
  const allowed = (...names) => Object.keys(opt).every((k) => k === '--trust' || names.includes(k));
  const report = (r) => {
    for (const w of r.warnings || []) io.log(`warning ${w}`);
    for (const n of r.notes || []) io.log(`note    ${n}`);
    for (const e of r.errors) io.error(`error   ${e}`);
  };
  const keyId = opt['--key-id'] || DEFAULT_KEY_ID;

  if (cmd === 'validate') {
    if (pos.length !== 1 || !allowed()) return bad();
    const r = validate(pos[0], { keys });
    report(r);
    const { id, version } = r.manifest || {};
    if (r.ok) io.log(`ok      ${basename(resolve(pos[0]))}: ${id} ${version} (API ${API_VERSION})`);
    return r.ok ? 0 : 1;
  }
  if (cmd === 'verify') {
    if (pos.length !== 1 || !allowed()) return bad();
    const target = pos[0];
    const isZip = existsSync(target) && lstatSync(target).isFile() && target.endsWith('.zip');
    const r = isZip ? verifyZip(readFileSync(target), { keys }) : verify(target, { keys });
    report(r);
    if (r.ok) io.log(`ok      every file matches SIGNATURE.json, signed by ${r.keyId}`);
    return r.ok ? 0 : 1;
  }
  if (cmd === 'sign') {
    if (pos.length !== 1 || !opt['--key'] || !allowed('--key', '--key-id')) return bad();
    const r = sign(pos[0], { key: opt['--key'], keyId, keys });
    report(r);
    if (r.ok) io.log(`ok      signed ${r.id} ${r.version} with ${keyId}: ${r.files} files in SIGNATURE.json`);
    return r.ok ? 0 : 1;
  }
  if (cmd === 'pack') {
    if (pos.length !== 1 || !allowed('-o')) return bad();
    const r = pack(pos[0], opt['-o'], { keys });
    report(r);
    if (r.ok) {
      io.log(`ok      ${r.out}\n        ${r.files.length} files, sha256 ${r.sha256}, size ${r.size}, ` +
        `${r.signed ? 'signed' : 'not signed'}`);
    }
    return r.ok ? 0 : 1;
  }
  if (cmd === 'sounds') {
    const [sub, dir, from] = pos;
    if (sub === 'pack' && pos.length === 2 && (opt['--version'] || []).length === 1 &&
      allowed('--version', '--url', '--earlier', '-o')) {
      const r = packSounds(dir, { version: opt['--version'][0], out: opt['-o'], url: opt['--url'], earlier: opt['--earlier'] });
      report(r);
      if (r.ok) {
        io.log(`ok      ${r.out}`);
        io.log(`"soundPack": ${JSON.stringify(r.soundPack, null, 2)}`);
        if (!r.soundPack.url) io.log('note    once you know the asset\'s address, add "url"');
      }
      return r.ok ? 0 : 1;
    }
    if (sub === 'check' && pos.length === 3 && allowed()) {
      const r = checkSounds(dir, from, { keys });
      report(r);
      if (r.ok) io.log(`ok      ${r.soundPack.name} ${r.soundPack.version} is what the plugin names`);
      return r.ok ? 0 : 1;
    }
    return bad();
  }
  if (cmd === 'keygen') {
    if (pos.length !== 2 || !allowed()) return bad();
    const r = keygen(pos[0], pos[1]);
    report(r);
    if (r.ok) {
      io.log(`ok      ${r.privatePath} (mode 600: keep it offline, never in a repository)`);
      io.log(`        ${r.publicPath}: ${pos[1]} ${r.publicKey}`);
      io.log('        to use it, pin the public key in Rig and in PINNED_KEYS (tools/rigp.mjs), then release that');
    }
    return r.ok ? 0 : 1;
  }
  if (cmd === 'catalogue') {
    const [sub, ...rest] = pos;
    if (sub === 'verify') {
      if (rest.length !== 1 || !allowed()) return bad();
      let cat;
      try {
        cat = JSON.parse(readFileSync(rest[0], 'utf8'));
      } catch (e) {
        io.error(`error   ${rest[0]}: ${e.code || e.message}`);
        return 1;
      }
      const errors = catalogueErrors(cat, { keys });
      report({ errors });
      if (!errors.length) {
        for (const line of listed(cat).flatMap(releaseLines)) io.log(`note    ${line}`);
        io.log(`ok      seq ${cat.seq}, ${cat.plugins.length} plugin(s), ${cat.packs?.length ? `${cat.packs.length} sound pack(s), ` : ''}${cat.revoked.length} revocation(s), ` +
          `signed by ${cat.keyId}`);
      }
      return errors.length ? 1 : 0;
    }
    if (rest.length || !opt['--index'] || !opt['--key']) return bad();
    const base = { key: opt['--key'], keyId, keys };
    let r;
    if (sub === 'add') {
      if (!opt['--zip'] || !opt['--url'] || !allowed('--index', '--key', '--key-id', '--zip', '--url', '--summary',
        '--no-summary', '--group', '--label')) return bad();
      if (opt['--summary'] && opt['--no-summary']) return bad();
      const summary = opt['--no-summary'] ? null : opt['--summary'];
      r = catalogueAdd(opt['--index'], { ...base, zip: opt['--zip'], url: opt['--url'], summary, group: opt['--group'],
        label: opt['--label'] });
    } else if (sub === 'revoke') {
      if (!opt['--id'] || !opt['--version'] || !allowed('--index', '--key', '--key-id', '--id', '--version')) {
        return bad();
      }
      r = catalogueRevoke(opt['--index'], { ...base, id: opt['--id'], versions: opt['--version'] });
    } else if (sub === 'sign') {
      if (!allowed('--index', '--key', '--key-id')) return bad();
      r = catalogueSign(opt['--index'], base);
    } else {
      return bad();
    }
    report(r);
    if (r.ok) io.log(`ok      ${opt['--index']}: seq ${r.catalogue.seq}, signed by ${keyId}`);
    return r.ok ? 0 : 1;
  }
  return bad();
}

// realpath: run through a link it would do nothing, and say nothing
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
