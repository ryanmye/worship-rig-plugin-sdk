// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// Valid documents that, between them, reach every rule in spec/*.schema.json, each with every optional field filled.

export const SETTINGS_ALL_TYPES = [
  { key: 'title', type: 'text', label: 'Title', required: false, default: 'Hello' },
  { key: 'seconds', type: 'number', label: 'Seconds', required: true, default: 5, min: 0, max: 10, off: true },
  { key: 'loud', type: 'bool', label: 'Loud', default: true },
  { key: 'mode', type: 'choice', label: 'Mode', default: 'a',
    choices: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
  { key: 'host', type: 'lan-host', label: 'Host', default: '192.168.1.20' },
  { key: 'token', type: 'secret', label: 'Token', required: false },
  { key: 'sections', type: 'map', label: 'Sections', default: { verse: 1, intro: 'x' } },
];

export const MANIFESTS = {
  importer: {
    api: '1.0', id: 'com.example.full-importer', name: 'Full importer', version: '1.2.3-beta.1+build.5',
    author: 'Example Author', description: 'Every field filled.', kind: 'importer', minRig: '2.0.0', entry: 'lib/main.js',
    license: 'MIT', settingsVersion: 2, settings: SETTINGS_ALL_TYPES,
    permissions: {
      read: [{ pick: 'file', label: 'An installer', types: ['.pkg', '.dmg'] }],
      write: ['samples', 'pads'], convert: true, quotaGB: 40, notify: true,
    },
    importer: { outputs: ['samples', 'pads'] },
  },
  integration: {
    api: '1.0', id: 'org.example.follow', name: 'Follower', version: '0.1.0', author: 'Example Author',
    kind: 'integration', minRig: '2.1.0', entry: 'main.js', license: 'LicenseRef-Mine',
    settings: [{ key: 'host', type: 'lan-host', label: 'Host', required: true }],
    permissions: {
      read: ['song', 'library.index'], actions: ['cueSong', 'scenes.go'],
      net: [{ proto: 'ws', host: '$setting:host', port: 5280, scope: 'lan' }],
      exports: [{ name: 'next', label: 'Next' }], notify: true,
    },
    integration: { keepPlayingOnDisconnect: true },
  },
  player: {
    api: '1.1', id: 'org.example.player', name: 'Player', version: '0.1.0', author: 'Example Author',
    kind: 'integration', minRig: '2.2.0', entry: 'main.js', license: 'MIT',
    permissions: { read: ['song'], play: true }, integration: {},
  },
  planner: {
    api: '1.1', id: 'org.example.planner', name: 'Planner', version: '0.1.0', author: 'Example Author',
    kind: 'integration', minRig: '2.2.0', entry: 'main.js', license: 'MIT',
    permissions: { read: ['library.index'], setlist: true }, integration: {},
  },
  content: {
    api: '1.0', id: 'net.example.pads', name: 'Pads pack', version: '1.0.0', author: 'Example Author',
    kind: 'content', minRig: '2.0.0', license: 'CC0-1.0', permissions: {},
    content: { samples: ['samples/felt'], patchPacks: ['packs/main'], pads: ['pads'] },
  },
  // API 1.1: a panel in Perform's sidebar, on both code kinds
  panelIntegration: {
    api: '1.1', id: 'org.example.ambient', name: 'Ambient', version: '0.1.0', author: 'Example Author',
    kind: 'integration', minRig: '2.2.0', entry: 'main.js', license: 'MIT',
    permissions: { read: ['song'], panel: true }, panel: { title: 'Ambient' }, integration: {},
  },
  // API 1.2: a window of its own
  windowIntegration: {
    api: '1.2', id: 'org.example.lights', name: 'Lights', version: '0.1.0', author: 'Example Author',
    kind: 'integration', minRig: '2.3.0', entry: 'main.js', license: 'MIT',
    permissions: { read: ['song'], window: true }, integration: {},
    window: { entry: 'ui/window.html', title: 'Light show', width: 720, height: 460, minWidth: 420, minHeight: 300 },
  },
  // API 1.2: recordings of its own
  soundsIntegration: {
    api: '1.2', id: 'org.example.weather', name: 'Weather', version: '0.1.0', author: 'Example Author',
    kind: 'integration', minRig: '2.3.0', entry: 'main.js', license: 'MIT',
    permissions: { sounds: true }, integration: {},
    sounds: [{ id: 'rain', file: 'sounds/rain.m4a', label: 'Rain', loop: true, gain: 0.8, credit: 'A. Person, CC0' },
      { id: 'thunder-1', file: 'sounds/thunder.wav', label: 'Thunder', credit: 'A. Person, CC0' }],
  },
  // API 1.4: songs of its own
  songsIntegration: {
    api: '1.4', id: 'org.example.moods', name: 'Moods', version: '0.1.0', author: 'Example Author',
    kind: 'integration', minRig: '2.5.0', entry: 'main.js', license: 'MIT',
    permissions: { songs: true }, integration: {},
  },
  // API 1.6: sampled sounds that come with it
  packIntegration: {
    api: '1.6', id: 'org.example.moods', name: 'Moods', version: '1.2.0', author: 'Example Author',
    kind: 'integration', minRig: '2.8.0', entry: 'main.js', license: 'MIT',
    permissions: { songs: true }, integration: {},
    soundPack: { name: 'Moods sounds', version: '1.1.0', files: 'a'.repeat(64), bytes: 161447702,
      earlier: ['b'.repeat(64), 'c'.repeat(64)], sha256: 'd'.repeat(64), size: 154784416,
      url: 'https://github.com/example/moods/releases/download/v1.2.0/Moods-sounds-1.1.0.zip' },
  },
  // API 1.7: the notes the player plays
  keysIntegration: {
    api: '1.7', id: 'org.example.echo', name: 'Echo', version: '0.1.0', author: 'Example Author',
    kind: 'integration', minRig: '2.9.0', entry: 'main.js', license: 'MIT',
    permissions: { keys: true, play: true }, integration: {},
  },
  // API 1.7: a sound pack by itself
  soundPack: {
    api: '1.7', id: 'org.example.grand', name: 'Grand', version: '1.0.0', author: 'Example Author', license: 'CC-BY-4.0',
    kind: 'content', minRig: '2.9.0', description: 'Ten layers.', permissions: {},
    soundPack: { name: 'Grand', version: '1.0.0', files: 'a'.repeat(64), bytes: 112415000, sha256: 'd'.repeat(64), size: 112503861,
      url: 'https://github.com/example/grand/releases/download/v1.0.0/Grand-1.0.0.zip' },
  },
  panelImporter: {
    api: '1.1', id: 'org.example.panel-importer', name: 'Panel importer', version: '0.1.0', author: 'Example Author',
    kind: 'importer', minRig: '2.2.0', entry: 'main.js', license: 'MIT',
    permissions: { read: [{ pick: 'folder', label: 'A folder', types: ['.wav'] }], write: ['samples'], panel: true },
    panel: { title: 'Import' }, importer: { outputs: ['samples'] },
  },
};

/** API 1.1: a panel with every item type, each with every optional field filled. */
export const PANEL_ITEMS = [
  { type: 'heading', id: 'head', text: 'Ambient' },
  { type: 'text', id: 'hint', text: 'Pads follow the song key.', tone: 'muted', mini: false },
  { type: 'button', id: 'go', label: 'Start', style: 'primary', pressed: false, disabled: false, mini: true },
  { type: 'toggle', id: 'on', label: 'Shimmer', value: true, disabled: false, mini: false },
  { type: 'choice', id: 'mood', label: 'Mood', options: [{ value: 'calm', label: 'Calm' }, { value: 2, label: 'Two' }],
    value: 'calm', disabled: false, mini: true },
  { type: 'slider', id: 'level', label: 'Level', min: 0, max: 100, step: 5, value: 40, valueText: '40 %',
    disabled: false, mini: true },
  { type: 'row', id: 'transport', items: [{ type: 'button', id: 'prev', label: 'Prev' },
    { type: 'toggle', id: 'loop', label: 'Loop', value: false }] },
  { type: 'status', id: 'status', text: 'Playing Calm', mini: true },
  { type: 'surround', id: 'around' }, // API 1.4
];

/** API 1.4: a song with every field the format has. */
export const SONG = (() => {
  const band = { on: true, type: 'peak', hz: 400, db: -3, q: 1 };
  return {
    key: 'F#m', tempo: 68, volume: 0.6, notes: 'Let it ring.',
    places: [
      { instrument: [{ id: 'synth:warm-pad', name: 'Warm Pad', kind: 'pad' }, { kind: 'strings' }], level: 0.5,
        muted: false, pan: -0.2, width: 1.2, octave: -1, transpose: 0, range: [36, 84], velocity: 'custom',
        fixedVelocity: 90, touch: { shape: 1, min: 0.1, max: 0.9, top: 120 }, mono: 'off', sustain: true,
        pedalHold: 'natural', attack: 1.5, release: 3, sends: { reverb: 0.6, delay: 0.1, chorus: 0 },
        eq: { low: 1, high: -1, lowHz: 120, mid1: 0, mid1Hz: 400, mid1Q: 1, mid2: 0, mid2Hz: 2500, mid2Q: 1,
          highHz: 6000, cutHz: 80, hiCutHz: 9000, b1: band, b2: band, b3: band, b4: band, b5: band, b6: band, b7: band,
          b8: band },
        params: { cutoff: 900, warm: true } },
      { instrument: [{ kind: 'other' }], empty: true, pedalHold: 8 },
    ],
    fx: {
      reverb: { size: 0.9, damp: 0.4, predelay: 0.02, level: 1, lowCut: 200, highCut: 6000 },
      delay: { time: 0.5, feedback: 0.3, pingpong: true, tone: 0.5, sync: '1/4', level: 0.8 },
      chorus: { rate: 0.4, depth: 0.2, level: 1 },
      lofi: { amount: 0.1, wow: 0.2, flutter: 0.2, crackle: 0, bits: 0.5, tone: 0.5, saturation: 0.1 },
      eq: { low: 0, mid: 0, high: -2 }, comp: { amount: 0.3 },
    },
  };
})();

const call = (id, method, args) => (args === undefined ? { v: 1, t: 'call', id, method } : { v: 1, t: 'call', id, method, args });

export const MESSAGES = [
  { v: 1, t: 'hello', api: '1.0', id: 'com.example.hello-importer', version: '1.0.0' },
  { v: 1, t: 'welcome', api: '1.0', rig: '2.0.0', grants: { read: [{ h: 'h1', label: 'Library.pkg' }] },
    settings: { padSeconds: 60 }, limits: { quotaGB: 40, chunk: 1048576 } },
  { v: 1, t: 'welcome', api: '1.0', rig: '2.1.0', grants: { read: ['song', 'snapshot'] }, settings: {}, limits: {} },
  { v: 1, t: 'welcome', api: '1.6', rig: '2.8.0', grants: { songs: true }, settings: {}, limits: {},
    soundPack: { state: 'ready', version: '1.1.0' } },
  call('a', 'rig.info', {}),
  call(0, 'settings.get'),
  call(1, 'settings.migrate', { from: 1, to: 2, values: { a: 1 } }),
  call(2, 'storage.get', { key: 'last' }),
  call(3, 'storage.set', { key: 'last', value: { any: 'json' } }),
  call(4, 'status.set', { state: 'ok', text: 'Ready' }),
  call(5, 'ui.notify', { text: 'Imported 3 instruments' }),
  call('panel-1', 'panel.set', { items: PANEL_ITEMS }),
  call('panel-2', 'panel.update', { id: 'level', props: { text: 'x', tone: 'warn', label: 'Level', style: 'plain',
    pressed: true, disabled: false, value: 'calm', options: [{ value: 'a', label: 'A' }, { value: 1, label: 'B' }],
    min: 0, max: 10, step: 1, valueText: '5', mini: true } }),
  call('settings-1', 'settings.set', { values: { mood: 'calm', seconds: 4.5, loud: true, title: null,
    sections: { verse: 1 } } }),
  call(6, 'fs.list', { h: 'h1' }),
  call('fs-page-2', 'fs.list', { h: 'h1', cursor: 'p2', limit: 200 }),
  call(7, 'fs.stat', { h: 'h1' }),
  call(8, 'fs.open', { h: 'h1' }),
  call(9, 'out.begin', { out: 'o1', kind: 'samples', slug: 'felt-piano' }),
  call(10, 'out.write', { out: 'o1', path: 'raw/C3.wav', b64: 'UklGRg==', append: true }),
  call(11, 'out.mkdir', { out: 'o1', path: 'raw' }),
  call(12, 'out.commit', { out: 'o1', manifest: { instruments: [] } }),
  call(13, 'out.abort', { out: 'o1' }),
  call(14, 'convert', { src: 'o1:raw/C3.wav', dst: 'o1:samples/C3.m4a', format: 'aac', rate: 48000 }),
  call(15, 'convert', { src: 'h7', dst: 'o1:samples/D3.wav', format: 'wav' }),
  call(16, 'convert.cancel', {}),
  call(17, 'importer.scan', { roots: ['h1'] }),
  call(9007199254740991, 'importer.scan', { roots: ['h1', 'h2'], cursor: 'k:100', limit: 50 }),
  call(18, 'importer.import', { keys: ['k1'], out: 'o1' }),
  call(19, 'importer.cancel', {}),
  call(20, 'rig.get', { what: 'library.index' }),
  call(21, 'rig.subscribe', { topics: ['song', 'snapshot'] }),
  call(22, 'rig.act', { name: 'cueSong', args: ['song:abc'] }),
  call(23, 'net.ws.open', { url: 'ws://192.168.1.20:5280/path' }),
  call(24, 'net.ws.send', { sock: 's1', text: 'hi' }),
  call(25, 'net.ws.close', { sock: 's1' }),
  call(26, 'net.http', { url: 'http://192.168.1.20/api', method: 'POST', headers: { 'Content-Type': 'text/plain' },
    body: 'x' }),
  call(27, 'action.invoke', { name: 'next', args: [] }),
  call(28, 'play.start', {}),
  call(29, 'play.notes', { events: [{ at: 0.5, note: 60, vel: 40, dur: 2 }, { at: 0, note: 21, vel: 96, dur: 0.05 },
    { at: 10, note: 108, vel: 1, dur: 60, place: 15 }, { at: 1, note: 60, vel: 30, dur: 1, place: 0 }] }),
  call(290, 'play.notes', { events: [{ at: 0, note: 60, vel: 40, dur: 9, fade: 8 }, { at: 0, note: 62, vel: 40, dur: 1, fade: 0 }] }),
  call(291, 'play.level', { level: 0, secs: 0.05 }),
  call(292, 'play.level', { place: 15, level: 1.5, secs: 60, cut: 1000 }),
  call(297, 'play.level', { level: 0.5, secs: 2, room: 0.4 }), // API 1.7
  call(298, 'play.start', { away: 0.4 }),
  call(299, 'keys.listen', { on: true }),
  call(293, 'play.spots', { spots: [{ id: 'left', az: -62 }, { id: 'back_1', az: 180, el: 75, dist: 'horizon', width: 120 },
    { id: 'n', az: -180, el: -30, dist: 2, width: 0 }], secs: 120 }),
  call(294, 'play.notes', { events: [{ at: 0, note: 60, vel: 40, dur: 9, spot: 'left' }] }),
  call(295, 'surround.set', { mode: 'headphones' }),
  call(296, 'soundPack.get', {}), // API 1.6
  call(30, 'play.stop', {}),
  call(31, 'setlist.set', { name: 'Sunday 9:00', items: [{ song: 'song:abc', key: 'F#m' }, { song: 'song:def' }],
    hands: 'keep' }),
  call(32, 'setlist.undo', {}),
  call(33, 'window.open', {}),
  call(34, 'window.close', {}),
  call(35, 'window.send', { data: { scene: 'dawn' } }),
  call(36, 'window.send', { data: null }),
  call(37, 'sounds.list', {}),
  call(38, 'sounds.play', { id: 'rain', gain: 0.5, fade: 4, offset: 12.5, loop: true, room: 0.2 }),
  call(39, 'sounds.play', { id: 'u-3f2a' }),
  call(40, 'sounds.set', { id: 'rain', gain: 0, fade: 30 }),
  call(41, 'sounds.set', { id: 'rain', room: 1 }),
  call(410, 'sounds.play', { id: 'rain', loop: true, pos: 'around', secs: 1 }),
  call(412, 'sounds.play', { id: 'car', pos: { az: -90, el: -30, dist: 2, width: 0 } }),
  call(413, 'sounds.set', { id: 'rain', pos: 'around' }),
  call(414, 'sounds.set', { id: 'car', pos: { az: 180, el: 75, dist: 60, width: 120 } }),
  call(411, 'sounds.set', { id: 'rain', pos: { az: 90, dist: 'far' }, secs: 30 }),
  call(42, 'sounds.stop', { id: 'rain', fade: 0 }),
  call(43, 'sounds.stop', {}),
  call(44, 'sounds.import', {}),
  call(45, 'sounds.remove', { id: 'u-3f2a' }),
  call(46, 'songs.make', { name: 'Cavern', song: SONG, force: true }),
  call(47, 'songs.make', { name: 'Small', song: { tempo: null, halfMemory: true,
    places: [{ instrument: [{ kind: 'pad' }], reach: [36, 84] }] } }),
  call(48, 'songs.list', {}),
  call(49, 'songs.read', { id: 'song_a1' }),
  call(50, 'songs.remove', { id: 'song_a1' }),
  call(51, 'instruments.find', { name: 'flute', kind: 'wind', limit: 5 }),
  { v: 1, t: 'result', id: 46, ok: false, error: { code: 'edited', message: 'the user has changed it' } },
  { v: 1, t: 'event', name: 'sounds.changed', data: {} },
  { v: 1, t: 'event', name: 'sounds.ended', data: { id: 'thunder-1', reason: 'end' } },
  { v: 1, t: 'event', name: 'sounds.stopped', data: { reason: 'panic' } },
  { v: 1, t: 'event', name: 'surround.changed', data: { mode: 'speakers' } },
  { v: 1, t: 'event', name: 'soundPack.changed', data: { state: 'getting', version: '1.1.0' } }, // API 1.6
  { v: 1, t: 'event', name: 'instruments.changed', data: {} },
  { v: 1, t: 'event', name: 'keys.notes', data: { now: 12.5, playing: false, notes: [{ note: 60, vel: 72, at: 10.1, dur: 1.4 }] } }, // API 1.7
  { v: 1, t: 'event', name: 'keys.forget', data: { reason: 'panic' } },
  { v: 1, t: 'result', id: 33, ok: false, error: { code: 'refused', message: 'the user did not ask' } },
  { v: 1, t: 'result', id: 1, ok: true, value: { items: [] } },
  { v: 1, t: 'result', id: 'b', ok: false, error: { code: 'no-permission', message: 'needs write' } },
  { v: 1, t: 'event', name: 'settings.changed', data: { padSeconds: 30 } },
  { v: 1, t: 'event', name: 'system.wake' },
  { v: 1, t: 'event', name: 'stop.warning', data: { reason: 'idle' } },
  { v: 1, t: 'event', name: 'panel.input', data: { id: 'mood', value: 'calm' } },
  { v: 1, t: 'event', name: 'panel.shown', data: { shown: true } },
  { v: 1, t: 'event', name: 'net.ws.message', data: { sock: 's1', text: 'song' } },
  { v: 1, t: 'event', name: 'net.ws.closed', data: { sock: 's1' } },
  { v: 1, t: 'event', name: 'state.song', data: { id: 'song:abc' } },
  { v: 1, t: 'event', name: 'play.stopped', data: { reason: 'player' } },
  { v: 1, t: 'event', name: 'play.released', data: { reason: 'song' } },
  { v: 1, t: 'event', name: 'play.player', data: { playing: true } },
  { v: 1, t: 'event', name: 'window.opened', data: {} },
  { v: 1, t: 'event', name: 'window.closed', data: { reason: 'user' } },
  { v: 1, t: 'event', name: 'window.message', data: { data: [1, 'x'] } },
  { v: 1, t: 'status', state: 'connecting', text: 'Connecting to 192.168.1.20' },
  { v: 1, t: 'progress', state: 'importing', done: 1, failed: 0, total: 2,
    items: [{ key: 'k1', name: 'Felt Piano', state: 'converting', done: 3, total: 88 }] },
  { v: 1, t: 'log', level: 'info', text: 'hello' },
  { v: 1, t: 'ping', n: 1 },
  { v: 1, t: 'pong', n: 1 },
  { v: 1, t: 'stop', reason: 'quit' },
  { v: 1, t: 'bye' },
];

/** Results a plugin returns to the host's calls, with the schema entry each is checked against. */
export const VALUES = [
  ['#/$defs/value.importer.scan', { items: [{ key: 'k1', name: 'Felt Piano', out: 'samples', bytes: 8.1e8 }],
    next: 'k:100' }],
  ['#/$defs/value.importer.import', { imported: 1, failed: 0 }],
  ['#/$defs/value.setlist.set', { id: 'set:1', created: true, songs: 2, keys: 1 }],
  ['#/$defs/value.songs.make', { id: 'song_a1', created: true, missing: [{ place: 1, wanted: { name: 'Alto Flute' },
    used: { id: 'synth:warm-pad', name: 'Warm Pad', kind: 'pad', by: 'kind' } }] }],
  ['#/$defs/value.songs.list', { songs: [{ id: 'song_a1', name: 'Cavern', edited: false }], max: 64 }],
  ['#/$defs/value.songs.read', { id: 'song_a1', name: 'Cavern', edited: true, song: SONG }],
  ['#/$defs/value.soundPack.get', { state: 'getting' }],
  ['#/$defs/value.instruments.find', { instruments: [{ id: 'synth:warm-pad', name: 'Warm Pad', kind: 'pad',
    pack: 'Worship Rig' }], more: false }],
  ['#/$defs/value.settings.migrate', { values: { seconds: 120 } }],
];

export const PLUGIN_TYPES = ['hello', 'call', 'result', 'status', 'progress', 'log', 'pong', 'bye'];
export const HOST_TYPES = ['welcome', 'call', 'result', 'event', 'ping', 'stop'];
export const HOST_METHODS = ['settings.migrate', 'importer.scan', 'importer.import', 'importer.cancel', 'action.invoke'];

/** The directions a fixture message may travel: '#/$defs/fromPlugin', '#/$defs/fromHost' or both. */
export function directionsOf(m) {
  const out = [];
  const callFrom = m.t === 'call' ? (HOST_METHODS.includes(m.method) ? 'host' : 'plugin') : null;
  if (PLUGIN_TYPES.includes(m.t) && callFrom !== 'host') out.push('#/$defs/fromPlugin');
  if (HOST_TYPES.includes(m.t) && callFrom !== 'plugin') out.push('#/$defs/fromHost');
  return out;
}
