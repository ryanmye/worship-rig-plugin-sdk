// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// hello-sounds: a panel that plays the plugin's recordings and the user's own (API 1.2, spec/api.md §9.9). One button
// per sound, one level for all of them, and Add sounds….
import { createPlugin } from './rig-plugin.js';

/** Wire the plugin. Exported so the tests can run it against a fake host. */
export function setup(rig) {
  const st = { sounds: [], level: 0.6, note: '' };

  const items = () => [
    ...st.sounds.map((s) => ({ type: 'toggle', id: `s_${s.id}`, label: s.missing ? `${s.label} (its file is gone)` : s.label,
      value: s.playing, disabled: !!s.missing })),
    { type: 'slider', id: 'level', label: 'Level', min: 0, max: 1, step: 0.05, value: st.level },
    { type: 'button', id: 'add', label: 'Add sounds…' },
    ...(st.note ? [{ type: 'text', id: 'note', text: st.note, tone: 'muted' }] : []),
  ];
  const draw = () => rig.panel.set(items());
  /** What plays is Rig's to say: ask, then draw. */
  const refresh = async (note = '') => {
    st.sounds = (await rig.sounds.list()).sounds;
    st.note = note;
    await draw();
  };
  const quietly = (p) => p.catch((e) => refresh(e.code === 'busy' ? 'Not now: you are playing.' : e.message));

  rig.panel.onInput(async ({ id, value }) => {
    if (id === 'add') return quietly(rig.sounds.import());
    if (id === 'level') {
      st.level = value;
      return Promise.all(st.sounds.filter((s) => s.playing).map((s) => rig.sounds.set(s.id, { gain: value })));
    }
    const s = st.sounds.find((x) => `s_${x.id}` === id);
    if (!s) return undefined;
    if (value) await quietly(rig.sounds.play(s.id, { gain: st.level }));
    else await rig.sounds.stop(s.id, { fade: 3 });
    return refresh(st.note);
  });
  rig.sounds.onChanged(() => refresh());
  rig.sounds.onEnded(() => refresh());
  rig.sounds.onStopped((why) => refresh(why === 'player' ? 'Stopped: you played.' : ''));
  return { refresh };
}

if (globalThis.window?.webkit) {
  const rig = createPlugin({ id: 'org.example.hello-sounds', version: '0.1.0', api: '1.2' });
  const app = setup(rig);
  await rig.start();
  await app.refresh();
}
