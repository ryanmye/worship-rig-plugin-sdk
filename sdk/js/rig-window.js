// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// rig-window.js: for the page of a plugin's own window (API 1.2, spec/api.md §9.8). One small ES module, no
// dependencies. Copy it into your plugin folder beside the page.
//
//   import { send, onMessage } from './rig-window.js';
//   onMessage((data) => draw(data));      // what the main page's rig.window.send(data) sent
//   button.onclick = () => send({ mood: 'calm' });   // the main page's rig.window.onMessage(fn) gets it
//
// Rig gives the page one object, window.rigWindow {send, onMessage}, before any script runs; this wraps it. In a plain
// browser (to work on the look of the page) there is none: send() answers false, and preview(data) plays the part of
// the main page.

const bridge = globalThis.rigWindow || null;
const local = new Set();

/** True in a window Rig opened. */
export const inRig = !!bridge;

/**
 * Send a JSON value to the plugin's main page.
 * @param {*} data
 * @returns {boolean} false: it isn't JSON, is over 64 KiB, or over 60 a second (burst 120): it was dropped
 */
export function send(data) {
  return bridge ? bridge.send(data) : false;
}

/**
 * Listen for the main page's messages. What came before the first listener waits for it (the newest 120).
 * @param {(data: *) => void} fn
 * @returns {() => void} unsubscribe
 */
export function onMessage(fn) {
  if (bridge) return bridge.onMessage(fn);
  local.add(fn);
  return () => local.delete(fn);
}

/** Outside Rig: give the listeners `data`, as the main page would. In Rig it does nothing. */
export function preview(data) {
  if (!bridge) for (const fn of [...local]) fn(data);
}
