// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// Hello panel: the smallest `panel` plugin (API 1.1, spec/api.md §9.6). It adds a tab to Perform's sidebar with a
// heading, a choice of three moods, a switch, a level slider and a status line. Rig draws the controls and sends the
// user's input back; the plugin keeps the state and confirms each change with panel.update. The mood is also one of
// its settings: the panel writes it with settings.set, and a change in Settings › Plugins shows in the panel.

import { createPlugin } from './rig-plugin.js';

export const MOODS = Object.freeze([
  { value: 'calm', label: 'Calm' },
  { value: 'bright', label: 'Bright' },
  { value: 'deep', label: 'Deep' },
]);
const LEVEL = { min: 0, max: 100, step: 5 };

/** A level on the slider's steps, inside min…max. */
export function snapLevel(v) {
  const n = Math.round(v / LEVEL.step) * LEVEL.step;
  return Math.min(LEVEL.max, Math.max(LEVEL.min, n));
}

/** The status line for a state {mood, on, level}. */
export function statusLine(st) {
  const mood = MOODS.find((m) => m.value === st.mood).label;
  return st.on ? `${mood}, level ${st.level} %` : `${mood}, off`;
}

/** The whole panel for a state {mood, on, level}. */
export function panelItems(st) {
  return [
    { type: 'heading', text: 'Hello panel' },
    { type: 'choice', id: 'mood', label: 'Mood', options: MOODS.map((m) => ({ ...m })), value: st.mood },
    { type: 'toggle', id: 'on', label: 'Shimmer', value: st.on },
    { type: 'slider', id: 'level', label: 'Level', ...LEVEL, value: st.level, valueText: `${st.level} %`,
      disabled: !st.on },
    { type: 'status', id: 'status', text: statusLine(st) },
  ];
}

/**
 * Wire the plugin. Exported so tests can run it over a fake channel.
 * @param {import('./rig-plugin.js').RigPlugin} rig
 */
export function setup(rig) {
  const st = { mood: 'calm', on: false, level: 40 };
  rig.panelState = st;
  const isMood = (v) => MOODS.some((m) => m.value === v);

  // The mood setting changed (from the panel, or in Settings › Plugins): show it.
  rig.on('settings.changed', async (values) => {
    const mood = values && values.mood;
    if (!isMood(mood) || mood === st.mood) return;
    st.mood = mood;
    try {
      await rig.panel.update('mood', { value: st.mood });
      await rig.panel.update('status', { text: statusLine(st) });
    } catch (e) {
      rig.log('warn', `panel: ${e.message}`);
    }
  });

  // Rig has already drawn the user's change; confirm it (or correct it), then say what is on in the status line.
  rig.panel.onInput(async ({ id, value }) => {
    try {
      if (id === 'mood') {
        // Write the setting first; if Rig refuses it, the panel goes back to the stored mood.
        if (isMood(value) && value !== st.mood) {
          const was = st.mood;
          st.mood = value; // before the answer, so the settings.changed it brings has nothing left to do
          try {
            await rig.setSettings({ mood: value });
          } catch (e) {
            st.mood = was;
            rig.log('warn', `settings: ${e.message}`);
          }
        }
        await rig.panel.update('mood', { value: st.mood });
      } else if (id === 'on') {
        if (typeof value === 'boolean') st.on = value;
        await rig.panel.update('on', { value: st.on });
        await rig.panel.update('level', { disabled: !st.on });
      } else if (id === 'level') {
        if (typeof value === 'number') st.level = snapLevel(value);
        await rig.panel.update('level', { value: st.level, valueText: `${st.level} %` });
      } else {
        return;
      }
      await rig.panel.update('status', { text: statusLine(st) });
    } catch (e) {
      rig.log('warn', `panel: ${e.message}`);
    }
  });

  /** After start(): each run starts with no panel, so send the whole panel, with the stored mood. */
  rig.showPanel = () => {
    if (isMood(rig.settings.mood)) st.mood = rig.settings.mood;
    return rig.panel.set(panelItems(st));
  };
  return rig;
}

// In Rig's plugin view, start for real. Under a test (no webkit handler) the module only exports.
if (globalThis.webkit && globalThis.webkit.messageHandlers && globalThis.webkit.messageHandlers.rigPlugin) {
  const rig = setup(createPlugin({ id: 'com.example.hello-panel', version: '1.0.0', api: '1.1' }));
  rig.start()
    .then(() => rig.showPanel())
    .then(() => rig.status('ok'))
    .catch((e) => rig.log('error', `start failed: ${e.message}`));
}
