// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// The window's page. It has no Rig API: it draws the state the main page sends, and sends back what the user picks.

import { send, onMessage, inRig, preview } from './rig-window.js';

/** Scene → [sky top, sky bottom, the lights' colours]. */
const LOOK = {
  dawn: ['#1b1430', '#7a3b45', ['255 176 120', '255 120 140', '255 214 160']],
  sea: ['#06151f', '#0e4350', ['90 220 210', '110 170 255', '180 255 230']],
  night: ['#05060d', '#171a3a', ['150 140 255', '90 120 255', '230 220 255']],
};
const canvas = document.getElementById('sky');
const g = canvas.getContext('2d');
const buttons = [...document.querySelectorAll('[data-scene]')];
const still = matchMedia('(prefers-reduced-motion: reduce)');
let state = { scene: 'dawn', glow: 60 };
let glow = null; // eased toward the state's; null until the first state

onMessage((s) => {
  if (!s || !LOOK[s.scene]) return;
  state = s;
  for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.scene === s.scene));
  // at once: while the window is covered WebKit stops its animation frames
  draw(performance.now());
});
for (const b of buttons) b.addEventListener('click', () => send({ id: 'scene', value: b.dataset.scene }));
function draw(ms) {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const dpr = devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const [top, bottom, lights] = LOOK[state.scene];
  const sky = g.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, top);
  sky.addColorStop(1, bottom);
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h);
  g.globalCompositeOperation = 'lighter';
  glow = glow === null ? state.glow / 100 : glow + (state.glow / 100 - glow) * 0.04;
  const t = still.matches ? 0 : ms / 1000;
  for (let i = 0; i < 9; i++) {
    const x = w * (0.5 + 0.42 * Math.sin(t * (0.05 + i * 0.011) + i * 2.1));
    const y = h * (0.46 + 0.34 * Math.cos(t * (0.043 + i * 0.013) + i * 1.3));
    const r = Math.min(w, h) * (0.16 + 0.05 * (i % 4)) * (0.85 + 0.15 * Math.sin(t * 0.3 + i));
    const c = lights[i % lights.length];
    const light = g.createRadialGradient(x, y, 0, x, y, r);
    light.addColorStop(0, `rgb(${c} / ${0.55 * glow})`);
    light.addColorStop(1, `rgb(${c} / 0)`);
    g.fillStyle = light;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
}

requestAnimationFrame(function frame(ms) {
  draw(ms);
  requestAnimationFrame(frame);
});
if (!inRig) preview(state);
