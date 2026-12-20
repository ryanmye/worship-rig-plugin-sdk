// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// The rule snapshot (review N1): every rule of both schemas with its value, committed as test/rules.snapshot.json.
// Deleting or loosening a rule changes the snapshot, so the test fails until someone rewrites the snapshot on
// purpose:   node test/lib/snapshot.mjs --write
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { listRules, resolvePointer } from '../../tools/schema-lite.mjs';

const read = (p) => JSON.parse(readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8'));
export const SNAPSHOT_FILE = fileURLToPath(new URL('../rules.snapshot.json', import.meta.url));

/** {rule: value}: a required property or dependentRequired key maps to its list, a false subschema to false. */
export function ruleSnapshot(schema) {
  const out = {};
  for (const rule of listRules(schema)) {
    const m = /^(.*)\/(required|dependentRequired)\/([^/]+)$/.exec(rule);
    if (m) {
      const node = resolvePointer(schema, m[1]);
      out[rule] = m[2] === 'required' ? true : node.dependentRequired[m[3].replace(/~1/g, '/').replace(/~0/g, '~')];
    } else {
      out[rule] = resolvePointer(schema, rule);
    }
  }
  return out;
}

export function currentSnapshot() {
  return {
    manifest: ruleSnapshot(read('spec/manifest.schema.json')),
    messages: ruleSnapshot(read('spec/messages.schema.json')),
  };
}

if (process.argv[2] === '--write') {
  writeFileSync(SNAPSHOT_FILE, JSON.stringify(currentSnapshot(), null, 1) + '\n');
  console.log(`wrote ${SNAPSHOT_FILE}`);
}
