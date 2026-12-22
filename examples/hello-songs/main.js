// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// Hello songs: the smallest `songs` plugin (API 1.4, spec/api.md §9.10). A mood is plain JSON: a name and a song that says
// which instruments it wishes for and how each is set. Rig makes the song in the user's library with what is there. The
// user may change it; the plugin's Update then leaves theirs alone until they press "Put mine back".

import { createPlugin } from './rig-plugin.js';

/** The mood, as it could stand in a file: JSON.stringify(MOOD) is what you share, JSON.parse reads it back. */
export const MOOD = {
  name: 'Harbour',
  song: {
    key: 'D',
    tempo: 60,
    notes: 'Hold the root low, one note at a time on top.',
    places: [
      // wishes in order: this very instrument, or one of that name, or any pad
      { instrument: [{ id: 'synth:warm-pad', name: 'Warm Pad' }, { kind: 'pad' }],
        level: 0.6, width: 1.2, release: 4, sends: { reverb: 0.5 } },
      { instrument: [{ name: 'Alto Flute' }, { kind: 'wind' }, { id: 'synth:glass-pad' }],
        level: 0.4, range: [60, 96], attack: 1.5, sends: { reverb: 0.7, delay: 0.2 } },
      { instrument: [{ kind: 'bass' }], level: 0.5, octave: -1, range: [24, 52], velocity: 'soft' },
    ],
    fx: { reverb: { size: 0.85, lowCut: 180, highCut: 7000 }, delay: { time: 0.75, feedback: 0.4 } },
  },
};

/** What to say about an answer of songs.make. */
export function report({ id, missing }) {
  const name = (w) => w.name || w.id || `a ${w.kind}`;
  const lines = missing.map((m) => (m.used ? `${name(m.wanted)} isn't here: ${m.used.name} plays its part`
    : `${name(m.wanted)} isn't here: its place is empty`));
  if (id === null) return 'None of its instruments are here.';
  return lines.length ? lines.join('. ') : 'In your library, with every instrument.';
}

/** The panel for a state {has, edited, text}. */
export function panelItems(st) {
  return [
    { type: 'text', id: 'about', text: 'A pad, a flute and a low note, in D.' },
    { type: 'button', id: 'make', label: st.has ? 'Update it' : 'Add it to my library', style: 'primary',
      disabled: st.edited },
    ...(st.edited ? [{ type: 'button', id: 'force', label: 'Put mine back (yours goes)' }] : []),
    ...(st.text ? [{ type: 'status', id: 'status', text: st.text.slice(0, 80) }] : []),
  ];
}

/**
 * Wire the plugin. Exported so tests can run it over a fake channel.
 * @param {import('./rig-plugin.js').RigPlugin} rig
 */
export function setup(rig) {
  const st = { has: false, edited: false, text: '' };
  const draw = () => rig.panel.set(panelItems(st)).catch((e) => rig.log('warn', `panel: ${e.message}`));
  /** What the library says now: the user may have changed or deleted the song. */
  const look = async () => {
    const { songs } = await rig.songs.list();
    const mine = songs.find((s) => s.name === MOOD.name);
    st.has = !!mine;
    st.edited = !!mine && mine.edited;
    if (st.edited) st.text = 'You have changed it, so it stays yours.';
  };
  const make = async (force) => {
    try {
      st.text = report(await rig.songs.make(MOOD.name, MOOD.song, { force }));
    } catch (e) {
      st.text = { edited: 'You have changed it, so it stays yours.', locked: 'Perform Lock is on.',
        busy: 'You have a song of that name already.' }[e.code] || `Not made: ${e.message}`;
    }
    await look();
    await draw();
  };
  // `force` works because this runs just after the user's own press
  rig.panel.onInput(({ id }) => (id === 'make' ? make(false) : id === 'force' ? make(true) : undefined));
  rig.showPanel = async () => {
    await look();
    await draw();
  };
  return rig;
}

// In Rig's plugin view, start for real. Under a test (no webkit handler) the module only exports.
if (globalThis.webkit && globalThis.webkit.messageHandlers && globalThis.webkit.messageHandlers.rigPlugin) {
  const rig = setup(createPlugin({ id: 'com.example.hello-songs', version: '1.0.0', api: '1.4' }));
  rig.start()
    .then(() => rig.showPanel())
    .then(() => rig.status('ok'))
    .catch((e) => rig.log('error', `start failed: ${e.message}`));
}
