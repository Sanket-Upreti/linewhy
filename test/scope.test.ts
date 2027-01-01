/**
 * Scope extraction and explanation parsing — the deterministic half of
 * `linewhy what`. The model's prose cannot be asserted on; which lines it was
 * shown, and whether its reply survives validation, can be.
 *
 *   node --test test/
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { findScope } from '../src/scope.ts';
import { parseExplanation } from '../src/explain.ts';

const lines = (s: string): string[] => s.replace(/^\n/, '').split('\n');

const NESTED = lines(`
export function outer(a: number): string {
  const x = a * 2;
  if (x > 10) {
    return "big";
  }
  return "small";
}
`);

// --- findScope ---------------------------------------------------------------

test('findScope: reports the enclosing function, not the enclosing if', () => {
  // Line 4 is `return "big"`, inside an if, inside a function. Someone asking
  // what this code does means the function; the if is an implementation
  // detail of it.
  const scope = findScope(NESTED, 4);
  assert.equal(scope.how, 'declaration');
  assert.match(scope.signature, /function outer/);
  assert.equal(scope.start, 1);
  assert.equal(scope.end, 7, 'should run to the function’s closing brace');
});

test('findScope: works when the target is the declaration itself', () => {
  const scope = findScope(NESTED, 1);
  assert.equal(scope.how, 'declaration');
  assert.match(scope.signature, /function outer/);
});

test('findScope: handles an arrow function assigned to a const', () => {
  const src = lines(`
const handler = async (req: Request) => {
  const body = await req.json();
  return body;
};
`);
  const scope = findScope(src, 3);
  assert.equal(scope.how, 'declaration');
  assert.match(scope.signature, /const handler/);
  assert.equal(scope.start, 1);
  assert.equal(scope.end, 4, 'the `};` line closes the block and belongs to it');
});

test('findScope: a top-level constant has no enclosing function', () => {
  // Falls back to a window rather than pretending. The caller renders this
  // differently, so the reader is not told a function was found.
  const src = lines(`
import { x } from "y";

const CACHE_TTL_MS = 15 * 60 * 1000;
`);
  const scope = findScope(src, 3);
  assert.equal(scope.how, 'window');
  assert.match(scope.signature, /CACHE_TTL_MS/);
  assert.ok(scope.lines.length > 0);
});

test('findScope: the window is clamped to the file', () => {
  const src = lines(`
const a = 1;
const b = 2;
`);
  const scope = findScope(src, 1);
  assert.equal(scope.start, 1);
  assert.ok(scope.end <= src.length, 'must not run past the end of the file');
});

test('findScope: maxLines bounds what gets sent', () => {
  const body = Array.from({ length: 500 }, (_, i) => `  const v${i} = ${i};`);
  const src = ['function huge() {', ...body, '}'];
  const scope = findScope(src, 400, 50);
  assert.ok(scope.lines.length <= 50, `got ${scope.lines.length} lines`);
  assert.ok(scope.start <= 400 && scope.end >= 400, 'the asked-about line must be included');
});

test('findScope: rejects a line outside the file', () => {
  assert.throws(() => findScope(NESTED, 0), RangeError);
  assert.throws(() => findScope(NESTED, 999), RangeError);
});

test('findScope: the returned lines match the reported range', () => {
  const scope = findScope(NESTED, 4);
  assert.equal(scope.lines.length, scope.end - scope.start + 1);
  assert.equal(scope.lines[0], NESTED[scope.start - 1]);
});

// --- parseExplanation --------------------------------------------------------

const full = JSON.stringify({
  summary: 'Builds an invoice line from an input.',
  receives: ['c -- LineInput', 'discount -- fraction, not a percentage'],
  does: ['computes line totals', 'assembles the pick'],
  returns: 'a InvoiceLine',
  notes: ['discount is multiplied by 100 on the way out'],
});

test('parseExplanation: a complete reply', () => {
  const r = parseExplanation(full);
  assert.equal(r.ok, true);
  assert.equal(r.ok && r.value.receives.length, 2);
  assert.equal(r.ok && r.value.does.length, 2);
});

test('parseExplanation: survives fences and surrounding prose', () => {
  assert.equal(parseExplanation('```json\n' + full + '\n```').ok, true);
  assert.equal(parseExplanation(`Here you go:\n${full}\nHope that helps.`).ok, true);
});

test('parseExplanation: a constant needs no receives or returns', () => {
  // The `what` prompt tells the model to leave these empty for non-functions,
  // so an empty array must be valid rather than a parse failure.
  const r = parseExplanation(
    JSON.stringify({ summary: 'A cache TTL.', receives: [], does: ['holds 15 minutes in ms'] }),
  );
  assert.equal(r.ok, true);
  assert.deepEqual(r.ok && r.value.receives, []);
  assert.equal(r.ok && r.value.returns, 'nothing', 'a missing return should read as nothing');
});

test('parseExplanation: rejects a reply with no steps', () => {
  // A summary with no `does` is the shape a model produces when it has not
  // actually read the code. It is worse than an error because it looks fine.
  assert.equal(parseExplanation(JSON.stringify({ summary: 'Does things.', does: [] })).ok, false);
  assert.equal(parseExplanation(JSON.stringify({ summary: 'Does things.' })).ok, false);
});

test('parseExplanation: rejects an empty summary', () => {
  assert.equal(parseExplanation(JSON.stringify({ summary: '   ', does: ['x'] })).ok, false);
});

test('parseExplanation: drops non-string entries rather than failing', () => {
  const r = parseExplanation(
    JSON.stringify({ summary: 'x', does: ['real step', 42, null, '  '], returns: 'y' }),
  );
  assert.equal(r.ok, true);
  assert.deepEqual(r.ok && r.value.does, ['real step']);
});

test('parseExplanation: rejects non-JSON', () => {
  assert.equal(parseExplanation('This function builds an invoice line.').ok, false);
  assert.equal(parseExplanation('').ok, false);
});
