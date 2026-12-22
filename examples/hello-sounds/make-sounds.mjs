// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// Writes this example's two recordings: a few seconds of filtered noise and a bell. This repository holds no audio, so run
// it once before you install or validate the example:   node examples/hello-sounds/make-sounds.mjs [folder]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RATE = 22050;

/** A 16-bit mono WAV of `seconds`, each sample from fn(t). */
export function wav(seconds, fn) {
  const n = Math.round(seconds * RATE);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); // PCM
  b.writeUInt16LE(1, 22); // mono
  b.writeUInt32LE(RATE, 24);
  b.writeUInt32LE(RATE * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, fn(i / RATE))) * 32767), 44 + i * 2);
  return b;
}

/** @param {string} dir the plugin's folder */
export function makeSounds(dir) {
  mkdirSync(join(dir, 'sounds'), { recursive: true });
  let seed = 1;
  let low = 0;
  const wind = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    low += 0.04 * (seed / 2147483648 - 1 - low);
    return low * 2.5;
  };
  const bell = (t) => 0.5 * Math.exp(-3 * t) * (Math.sin(2 * Math.PI * 660 * t) + 0.4 * Math.sin(2 * Math.PI * 1821 * t));
  writeFileSync(join(dir, 'sounds', 'wind.wav'), wav(6, wind));
  writeFileSync(join(dir, 'sounds', 'bell.wav'), wav(2, bell));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  makeSounds(process.argv[2] || fileURLToPath(new URL('.', import.meta.url)));
}
