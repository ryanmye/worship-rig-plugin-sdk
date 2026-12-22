// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// Hello window: the smallest `window` plugin (API 1.2, spec/api.md §9.8). This is its main page, which Rig runs hidden:
// it keeps the state and has the API. window.html is a second page with no API of its own: it draws what this page
// sends and sends back what the user does. The user opens it with Rig's Open window button, or with this panel's.

import { createPlugin } from './rig-plugin.js';

export const SCENES = Object.freeze([
  { value: 'dawn', label: 'Dawn' },
  { value: 'sea', label: 'Sea' },
  { value: 'night', label: 'Night' },
]);
const isScene = (v) => SCENES.some((s) => s.value === v);

/** The panel for a state {scene, glow}. */
export function panelItems(st, open) {
  return [
    { type: 'choice', id: 'scene', label: 'Scene', options: SCENES.map((s) => ({ ...s })), value: st.scene },
    { type: 'slider', id: 'glow', label: 'Glow', min: 0, max: 100, step: 5, value: st.glow, valueText: `${st.glow} %` },
    { type: 'button', id: 'show', label: open ? 'Bring the lights to the front' : 'Show the lights', style: 'primary' },
  ];
}

/**
 * Wire the plugin. Exported so tests can run it over a fake channel.
 * @param {import('./rig-plugin.js').RigPlugin} rig
 */
export function setup(rig) {
  const st = { scene: 'dawn', glow: 60 };
  rig.lights = st;
  const warn = (what) => (e) => rig.log('warn', `${what}: ${e.message}`);
  // The window draws from the whole state, so a message that is dropped is put right by the next one.
  const show = () => {
    if (rig.window.isOpen) rig.window.send({ ...st }).catch(warn('window'));
  };
  const change = (id, value) => {
    if (id === 'scene' && isScene(value)) st.scene = value;
    else if (id === 'glow' && typeof value === 'number') st.glow = Math.min(100, Math.max(0, Math.round(value)));
    else return;
    const props = id === 'glow' ? { value: st.glow, valueText: `${st.glow} %` } : { value: st.scene };
    rig.panel.update(id, props).catch(warn('panel'));
    show();
  };
  const label = () => rig.panel.update('show', { label: panelItems(st, rig.window.isOpen)[2].label })
    .catch(warn('panel'));

  rig.panel.onInput(({ id, value }) => {
    // The user pressed our button, so Rig lets us open the window now. Without that press it answers `refused`.
    if (id === 'show') rig.window.open().catch(warn('window'));
    else change(id, value);
  });
  rig.window.onOpened(() => {
    show();
    label();
  });
  rig.window.onClosed(label);
  rig.window.onMessage((m) => {
    if (m && typeof m === 'object') change(m.id, m.value);
  });
  rig.showPanel = () => rig.panel.set(panelItems(st, rig.window.isOpen));
  return rig;
}

// In Rig's plugin view, start for real. Under a test (no webkit handler) the module only exports.
if (globalThis.webkit && globalThis.webkit.messageHandlers && globalThis.webkit.messageHandlers.rigPlugin) {
  const rig = setup(createPlugin({ id: 'com.example.hello-window', version: '1.0.0', api: '1.2' }));
  rig.start()
    .then(() => rig.showPanel())
    .then(() => rig.status('ok'))
    .catch((e) => rig.log('error', `start failed: ${e.message}`));
}
