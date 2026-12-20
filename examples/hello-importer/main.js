// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// Hello importer: the smallest useful importer. The user picks a folder of WAV files named by note (C3.wav, F#4.wav);
// each folder becomes one My Samples instrument. Rig converts the audio (convert), checks the manifest and installs
// the folder (out.commit). This file sees handles, never paths, and never touches the network.

import { createPlugin, RigError, cleanText } from './rig-plugin.js';

const NOTE_FILE = /^([A-G])([#b]?)(-?[0-9])\.wav$/i;
const SHARP_TO_FLAT = { 'C#': 'Db', 'D#': 'Eb', 'F#': 'Gb', 'G#': 'Ab', 'A#': 'Bb' };
const STEPS = { C: 0, Db: 1, D: 2, Eb: 3, E: 4, F: 5, Gb: 6, G: 7, Ab: 8, A: 9, Bb: 10, B: 11 };

/** "f#4.wav" → {note: 'Gb4', midi: 66}; null if the name is not a note. */
export function parseNote(fileName) {
  const m = NOTE_FILE.exec(fileName);
  if (!m) return null;
  let pitch = m[1].toUpperCase() + m[2];
  pitch = SHARP_TO_FLAT[pitch] || pitch;
  if (!(pitch in STEPS)) return null; // Cb, Fb, E#, B#: not used by Rig's note names
  const octave = Number(m[3]);
  return { note: `${pitch}${octave}`, midi: (octave + 1) * 12 + STEPS[pitch] };
}

/** "My Piano!" → "my-piano" */
export function slugify(name) {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '');
  return s || 'instrument';
}

/**
 * Wire the importer handlers onto a plugin. Exported so tests can run it over a fake channel.
 * @param {import('./rig-plugin.js').RigPlugin} rig
 */
export function setup(rig) {
  const folders = new Map(); // scan key → {name, notes: [{note, midi, h}]}
  let found = [];            // the last scan's items, handed out a page at a time

  /** Every entry of a folder: fs.list answers a page at a time (spec §9.3). */
  async function listAll(h, signal) {
    const all = [];
    let cursor;
    do {
      if (signal.aborted) throw new RigError('cancelled', 'scan cancelled');
      const page = await rig.call('fs.list', cursor ? { h, cursor } : { h });
      all.push(...page.entries);
      cursor = page.next;
    } while (cursor);
    return all;
  }

  /** One page of the scan's items: `next` is the index to continue from. */
  function page(start, limit) {
    const items = found.slice(start, start + limit);
    const end = start + items.length;
    return end < found.length ? { items, next: String(end) } : { items };
  }

  rig.handle('importer.scan', async ({ roots, cursor, limit = 50 }, { signal }) => {
    if (cursor !== undefined) return page(Number(cursor) || 0, limit);
    folders.clear();
    found = [];
    const items = found;
    let done = 0;
    for (const h of roots) {
      if (signal.aborted) throw new RigError('cancelled', 'scan cancelled');
      const folder = await rig.call('fs.stat', { h });
      const name = cleanText(folder.name, 128).trim() || 'Instrument';
      const entries = await listAll(h, signal);
      const notes = [];
      let bytes = 0;
      for (const e of entries) {
        const n = e.kind === 'file' ? parseNote(e.name) : null;
        if (!n) continue;
        notes.push({ ...n, h: e.h });
        bytes += e.bytes || 0;
      }
      done++;
      rig.progress({ state: 'scanning', done, total: roots.length });
      if (!notes.length) continue;
      notes.sort((a, b) => a.midi - b.midi);
      folders.set(h, { name, notes });
      items.push({ key: h, name, out: 'samples', bytes });
    }
    return page(0, limit);
  });

  rig.handle('importer.import', async ({ keys, out }, { signal }) => {
    let imported = 0;
    let failed = 0;
    const items = keys.map((key) => ({ key, name: folders.has(key) ? folders.get(key).name : 'Missing',
      state: 'waiting' }));
    // progress carries only the item that changed (spec §8.2), so it stays small whatever the run's size
    const report = (state, item) => rig.progress({ state, items: item ? [item] : [], done: imported, failed,
      total: keys.length });
    for (const item of items) {
      if (signal.aborted) break;
      const folder = folders.get(item.key);
      if (!folder) {
        item.state = 'failed';
        failed++;
        continue;
      }
      item.state = 'converting';
      report('importing', item);
      const slug = slugify(folder.name);
      try {
        await rig.call('out.begin', { out, kind: 'samples', slug });
        for (const n of folder.notes) {
          if (signal.aborted) throw new RigError('cancelled', 'import cancelled');
          await rig.call('convert', { src: n.h, dst: `${out}:samples/${n.note}.m4a`, format: 'aac' }, { signal });
        }
        const manifest = {
          instruments: [{
            id: slug,
            name: folder.name,
            category: 'piano',
            ext: 'm4a',
            layers: [{ vel: [0, 127], dir: 'samples', notes: folder.notes.map((n) => n.note) }],
            release: rig.settings.release ?? 0.3,
            gainTrim: 0,
            license: 'user-provided',
            source: folder.name,
          }],
        };
        await rig.call('out.commit', { out, manifest });
        item.state = 'done';
        imported++;
        report('importing', item);
      } catch (e) {
        item.state = e.code === 'cancelled' ? 'cancelled' : 'failed';
        if (item.state === 'failed') failed++;
        rig.log('warn', `${folder.name}: ${e.message}`);
        await rig.call('out.abort', { out }).catch(() => {});
        report('importing', item);
      }
    }
    report(signal.aborted ? 'cancelled' : failed && !imported ? 'failed' : 'done');
    return { imported, failed };
  });
  return rig;
}

// In Rig's plugin view, start for real. Under a test (no webkit handler) the module only exports.
if (globalThis.webkit && globalThis.webkit.messageHandlers && globalThis.webkit.messageHandlers.rigPlugin) {
  const rig = setup(createPlugin({ id: 'com.example.hello-importer', version: '1.0.0' }));
  rig.start().then(() => rig.status('ok')).catch((e) => rig.log('error', `start failed: ${e.message}`));
}
