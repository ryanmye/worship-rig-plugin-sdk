// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// Hello surround: the smallest plugin that places its music (API 1.4, spec/api.md §9.11). Its panel has Rig's own Surround
// switch and two buttons: Round plays four notes, each from its own side; Closer holds one that comes from far behind to the
// front. It sends the same notes and places whatever the switch says: with Surround off they simply play as the song is mixed.

import { createPlugin } from './rig-plugin.js';

/** Four sides, and the one that moves. */
export const SPOTS = Object.freeze([
  { id: 'front', az: 0 }, { id: 'right', az: 90 }, { id: 'back', az: 180 }, { id: 'left', az: -90 }]);
export const FAR = Object.freeze({ id: 'closer', az: 150, dist: 'horizon', width: 40 });
export const NEAR = Object.freeze({ id: 'closer', az: 0, dist: 'near', width: 40 });

/** Four notes from session time `at`, one a second and a half, each in its own spot. */
export const round = (at) => SPOTS.map((s, i) => ({ at: at + i * 1.5, note: 60 + [0, 4, 7, 12][i], vel: 50, dur: 3,
  fade: 0.4, spot: s.id }));

/** What the panel says under the switch. */
export const words = (mode) => (mode === undefined ? 'This Rig can’t place sounds'
  : { off: 'Off: as the song is mixed', headphones: 'Round your head', speakers: 'Wide and deep' }[mode] ?? mode);

/**
 * Wire the plugin. Exported so tests can run it over a fake channel.
 * @param {import('./rig-plugin.js').RigPlugin} rig
 */
export function setup(rig) {
  let session = null; // start()'s answer while a session is open
  rig.play.on((name) => { if (name === 'play.stopped') session = null; });
  const open = async () => {
    if (session) return;
    session = await rig.play.start(); // busy while the player plays
    const mode = session.caps.surround?.mode; // no field: this Rig can't, and play.spots would say `failed`
    await rig.panel.update('mode', { text: words(mode) });
    if (mode !== undefined) await rig.play.spots([...SPOTS, FAR]);
  };
  const placed = (events) => (session.caps.surround ? events : events.map(({ spot, ...e }) => e));
  rig.surround.onChanged((mode) => rig.panel.update('mode', { text: words(mode) }));
  const press = (id, fn) => rig.panel.onInput(id, () => fn().catch((e) => rig.status('warning', e.message.slice(0, 80))));
  press('round', async () => {
    await open();
    await rig.play.notes(placed(round((rig.play.now() ?? 0) + 0.1)));
  });
  press('closer', async () => {
    await open();
    await rig.play.notes(placed([{ at: (rig.play.now() ?? 0) + 0.1, note: 48, vel: 50, dur: 24, fade: 3, spot: 'closer' }]));
    if (session.caps.surround) await rig.play.spots([NEAR], 20); // Rig keeps it slow: 10 degrees a second at most
  });
  /** After start(): draw the panel. */
  rig.draw = () => rig.panel.set([
    { type: 'surround' }, // Rig's own switch: no code here, and no input from it
    { type: 'status', id: 'mode', text: 'Press a button to hear it' },
    { type: 'row', items: [{ type: 'button', id: 'round', label: 'Round' }, { type: 'button', id: 'closer', label: 'Closer' }] },
  ]);
  return rig;
}

// In Rig's plugin view, start for real. Under a test (no webkit handler) the module only exports.
if (globalThis.webkit && globalThis.webkit.messageHandlers && globalThis.webkit.messageHandlers.rigPlugin) {
  const rig = setup(createPlugin({ id: 'com.example.hello-surround', version: '1.0.0', api: '1.4' }));
  rig.start()
    .then(() => rig.draw())
    .then(() => rig.status('ok'))
    .catch((e) => rig.log('error', `start failed: ${e.message}`));
}
