// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// Hello play: the smallest `play` plugin (API 1.1, spec/api.md §9.5). Its one export plays a slow broken chord in
// the key the player's hands use (the song topic's playKey); Rig plays the notes on the user's own sounds. It stops
// by itself when Rig says so (the player played, PANIC…), and Rig releases every note.

import { createPlugin } from './rig-plugin.js';

const STEPS = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9,
  'A#': 10, Bb: 10, B: 11 };

/** "Ebm" → {root: 3, minor: true}; anything else → C major. */
export function parseKey(name) {
  const m = /^([A-G][#b]?)(m?)$/.exec(typeof name === 'string' ? name : '');
  return m && m[1] in STEPS ? { root: STEPS[m[1]], minor: m[2] === 'm' } : { root: 0, minor: false };
}

/**
 * A broken chord (root, third, fifth, octave, then back down) starting at session time `at`, one note every `step`
 * seconds, each ringing `ring` seconds. Root around middle C (48–59).
 * @returns {{at: number, note: number, vel: number, dur: number}[]}
 */
export function brokenChord(key, at, { step = 0.6, ring = 2.4, vel = 48 } = {}) {
  const { root, minor } = parseKey(key);
  const base = 48 + root;
  const shape = [0, minor ? 3 : 4, 7, 12, 7, minor ? 3 : 4, 0];
  return shape.map((iv, i) => ({ at: at + i * step, note: base + iv, vel: i === 3 ? vel + 8 : vel, dur: ring }));
}

/**
 * Wire the plugin. Exported so tests can run it over a fake channel.
 * @param {import('./rig-plugin.js').RigPlugin} rig
 */
export function setup(rig) {
  let key = 'C';
  let open = false;
  const setSong = (song) => { key = song && typeof song.playKey === 'string' ? song.playKey : 'C'; };
  rig.on('state.song', setSong);
  rig.play.on((name) => { if (name === 'play.stopped') open = false; });
  rig.handle('action.invoke', async ({ name }) => {
    if (name !== 'chord') return null;
    if (!open) {
      await rig.play.start(); // busy while the player is playing or another plugin plays: say so in the status
      open = true;
    }
    const now = rig.play.now() ?? 0;
    await rig.play.notes(brokenChord(key, now + 0.05));
    return null;
  });
  /** After start(): follow the song (rig.get answers the current one, then state.song events). */
  rig.follow = async () => {
    await rig.call('rig.subscribe', { topics: ['song'] });
    setSong(await rig.call('rig.get', { what: 'song' }));
  };
  return rig;
}

// In Rig's plugin view, start for real. Under a test (no webkit handler) the module only exports.
if (globalThis.webkit && globalThis.webkit.messageHandlers && globalThis.webkit.messageHandlers.rigPlugin) {
  const rig = setup(createPlugin({ id: 'com.example.hello-play', version: '1.0.0', api: '1.1' }));
  rig.start()
    .then(() => rig.follow())
    .then(() => rig.status('ok'))
    .catch((e) => rig.log('error', `start failed: ${e.message}`));
}
