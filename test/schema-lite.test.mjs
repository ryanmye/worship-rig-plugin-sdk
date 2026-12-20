// schema-lite: each supported keyword with one valid and one invalid value, plus refusal of unsupported keywords.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile, listRules, errorPaths, formatErrors, APPLIED, ANNOTATIONS } from '../tools/schema-lite.mjs';
import { ruleCases } from './lib/rule-cases.mjs';

const KEYWORDS = [
  ['boolean true schema', true, 1, undefined],
  ['boolean false schema', { properties: { a: false } }, {}, { a: 1 }],
  ['type string', { type: 'string' }, 'x', 1],
  ['type integer', { type: 'integer' }, 3, 3.5],
  ['type number', { type: 'number' }, 3.5, '3.5'],
  ['type number refuses NaN', { type: 'number' }, 1, NaN],
  ['type null', { type: 'null' }, null, 0],
  ['type boolean', { type: 'boolean' }, false, 0],
  ['type object', { type: 'object' }, {}, []],
  ['type array', { type: 'array' }, [], {}],
  ['type list', { type: ['string', 'integer'] }, 4, 4.5],
  ['enum', { enum: ['a', 1, { b: [2] }] }, { b: [2] }, 'b'],
  ['const', { const: { a: [1, 2] } }, { a: [1, 2] }, { a: [2, 1] }],
  ['const ignores key order', { const: { a: 1, b: 2 } }, { b: 2, a: 1 }, { a: 1 }],
  ['pattern', { pattern: '^a+$' }, 'aaa', 'ab'],
  ['pattern ignores non-strings', { pattern: '^a+$' }, 5, undefined],
  // Unicode mode, as JSON Schema's ECMA-262 regexes are matched on code points: one '.' is one emoji
  ['pattern matches code points', { pattern: '^.$' }, '🎹', 'ab'],
  ['minLength counts code points', { minLength: 2 }, '🎹🎹', '🎹'],
  ['maxLength', { maxLength: 2 }, 'ab', 'abc'],
  ['minimum', { minimum: 1 }, 1, 0.5],
  ['maximum', { maximum: 1 }, 1, 1.5],
  ['exclusiveMinimum', { exclusiveMinimum: 0 }, 0.1, 0],
  ['minItems', { minItems: 1 }, [1], []],
  ['maxItems', { maxItems: 1 }, [1], [1, 2]],
  ['uniqueItems', { uniqueItems: true }, [{ a: 1 }, { a: 2 }], [{ a: 1 }, { a: 1 }]],
  ['items', { items: { type: 'string' } }, ['a', 'b'], ['a', 2]],
  ['properties', { properties: { a: { type: 'string' } } }, { a: 'x', b: 1 }, { a: 1 }],
  ['required', { required: ['a'] }, { a: 1 }, { b: 1 }],
  ['additionalProperties false', { properties: { a: true }, additionalProperties: false }, { a: 1 }, { a: 1, b: 2 }],
  ['additionalProperties schema', { additionalProperties: { type: 'number' } }, { a: 1 }, { a: 'x' }],
  ['propertyNames', { propertyNames: { minLength: 2 } }, { ab: 1 }, { a: 1 }],
  ['minProperties', { minProperties: 1 }, { a: 1 }, {}],
  ['maxProperties', { maxProperties: 0 }, {}, { a: 1 }],
  ['dependentRequired', { dependentRequired: { a: ['b'] } }, { a: 1, b: 1 }, { a: 1 }],
  ['allOf', { allOf: [{ minimum: 1 }, { maximum: 2 }] }, 2, 3],
  ['anyOf', { anyOf: [{ type: 'string' }, { type: 'integer' }] }, 1, 1.5],
  ['oneOf', { oneOf: [{ type: 'integer' }, { minimum: 2 }] }, 1, 3],
  ['oneOf with no match', { oneOf: [{ type: 'string' }] }, 'x', 1],
  ['not', { not: { type: 'string' } }, 1, 'x'],
  ['if/then', { if: { properties: { k: { const: 'a' } }, required: ['k'] }, then: { required: ['x'] } },
    { k: 'b' }, { k: 'a' }],
  ['if/else', { if: { type: 'string' }, else: { type: 'integer' } }, 'x', 1.5],
  ['$ref', { $defs: { n: { type: 'number' } }, properties: { a: { $ref: '#/$defs/n' } } }, { a: 1 }, { a: 'x' }],
  ['$ref with escaped pointer', { $defs: { 'a/b': { type: 'number' } }, $ref: '#/$defs/a~1b' }, 1, 'x'],
  ['$ref to the root', { properties: { kid: { $ref: '#' } }, required: ['n'] }, { n: 1, kid: { n: 2 } },
    { n: 1, kid: {} }],
];

for (const [name, schema, good, bad] of KEYWORDS) {
  test(`keyword: ${name}`, () => {
    const v = compile(schema);
    assert.equal(v(good).valid, true, JSON.stringify(v(good).errors));
    if (bad !== undefined) assert.equal(v(bad).valid, false);
  });
}

test('annotations are allowed and ignored', () => {
  const v = compile({ $schema: 'x', $id: 'y', $comment: 'c', title: 't', description: 'd', default: 1, examples: [1],
    $defs: {} });
  assert.equal(v('anything').valid, true);
  assert.ok(ANNOTATIONS.includes('$defs') && APPLIED.includes('if'));
});

test('unsupported keywords, bad refs, bad types and bad patterns are refused at compile time', () => {
  assert.throws(() => compile({ format: 'email' }), /unsupported keyword "format"/);
  assert.throws(() => compile({ properties: { a: { patternProperties: {} } } }), /patternProperties/);
  assert.throws(() => compile({ $ref: 'other.json#/x' }), /only local/);
  assert.throws(() => compile({ $ref: '#/$defs/missing' }), /unresolved/);
  assert.throws(() => compile({ type: 'float' }), /unknown type/);
  assert.throws(() => compile({ pattern: '(' }), /Invalid regular expression/);
  assert.throws(() => compile({ items: [{}] }), /tuple/);
  assert.throws(() => compile([]), /not an object/);
});

test('errors carry instance and schema paths', () => {
  const v = compile({ properties: { a: { items: { $ref: '#/$defs/s' } } }, $defs: { s: { type: 'string' } } });
  const r = v({ a: ['x', 2] });
  assert.equal(r.errors.length, 1);
  assert.equal(r.errors[0].instancePath, '/a/1');
  assert.equal(r.errors[0].schemaPath, '#/$defs/s/type');
  assert.deepEqual(formatErrors(r.errors), ['/a/1: must be string']);
  assert.deepEqual(formatErrors([{ instancePath: '', message: 'm' }]), ['(root): m']);
});

test('anyOf failures keep each branch\'s errors as causes', () => {
  const v = compile({ anyOf: [{ type: 'string' }, { minimum: 5 }] });
  const r = v(1);
  assert.deepEqual(errorPaths(r.errors), ['#/anyOf', '#/anyOf/0/type', '#/anyOf/1/minimum']);
});

test('if, then, else only report the branch that applies; the if itself never reports', () => {
  const v = compile({ if: { required: ['a'] }, then: { required: ['b'] }, else: { required: ['c'] } });
  assert.deepEqual(errorPaths(v({ a: 1 }).errors), ['#/then/required/b']);
  assert.deepEqual(errorPaths(v({}).errors), ['#/else/required/c']);
});

test('listRules lists each failable keyword once, per property for required, and skips if/not insides', () => {
  const schema = {
    type: 'object', required: ['a', 'b'], additionalProperties: false,
    properties: { a: { type: 'string', minLength: 1 }, b: false, c: true },
    if: { properties: { a: { const: 'x' } } }, then: { dependentRequired: { a: ['c'] } },
    not: { required: ['z'] },
  };
  assert.deepEqual(listRules(schema).sort(), ['#/additionalProperties', '#/not', '#/properties/a/minLength',
    '#/properties/a/type', '#/properties/b', '#/required/a', '#/required/b', '#/then/dependentRequired/a',
    '#/type'].sort());
});

test('the rule-case generator reports a rule no fixture reaches', () => {
  const schema = { type: 'object', properties: { a: { type: 'string' }, b: { maxLength: 2 } } };
  const v = compile(schema);
  const covered = new Set(ruleCases(schema, v, { a: 'x' }).map((c) => c.rule));
  const missing = listRules(schema).filter((r) => !covered.has(r));
  assert.deepEqual(missing, ['#/properties/b/maxLength']);
});
