/**
 * Parsers of other people's output.
 *
 * Everything here reads text produced by something outside this codebase --
 * git, a provider's error body, a model's reply -- which is exactly the
 * category that breaks without warning when the other side changes. Each case
 * below is either a bug that happened or a shape that was observed in the wild.
 *
 *   node --test test/
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseHunks } from '../src/git.ts';
import { isDailyLimit, parseResetDuration } from '../src/model.ts';
import { parseVerdict } from '../src/classify-model.ts';

// --- parseResetDuration ------------------------------------------------------

test('parseResetDuration: milliseconds are not minutes', () => {
  // The bug this guards: an `(ms|h|m|s)` alternation that tries `m` first reads
  // "185ms" as 185 minutes, and the symptom is a three-hour pause rather than
  // anything that looks like a parsing error.
  assert.equal(parseResetDuration('185ms'), 185);
});

test('parseResetDuration: compound durations', () => {
  assert.equal(parseResetDuration('1m48s'), 108_000);
  assert.equal(parseResetDuration('2h8m9.599s'), 7_689_599);
  assert.equal(parseResetDuration('7.66s'), 7660);
});

test('parseResetDuration: a bare number means seconds', () => {
  // Retry-After is defined as seconds, and several providers send just that.
  assert.equal(parseResetDuration('60'), 60_000);
  assert.equal(parseResetDuration('0.5'), 500);
});

test('parseResetDuration: unparseable input is null, never zero', () => {
  // null means "no information"; 0 would mean "retry immediately", which is
  // the worst possible reading of a rate limit.
  assert.equal(parseResetDuration(null), null);
  assert.equal(parseResetDuration(''), null);
  assert.equal(parseResetDuration('   '), null);
  assert.equal(parseResetDuration('soon'), null);
});

// --- isDailyLimit ------------------------------------------------------------

test('isDailyLimit: Groq phrasing, with spaces', () => {
  assert.equal(
    isDailyLimit('Rate limit reached … on tokens per day (TPD): Limit 100000, Used 99321'),
    true,
  );
});

test('isDailyLimit: Google phrasing, without spaces', () => {
  // This is the case that shipped broken: a spaced-only pattern matched Groq
  // and missed Google, so a spent daily quota was retried as if transient.
  assert.equal(isDailyLimit('GenerateRequestsPerDayPerProjectPerModel-FreeTier'), true);
});

test('isDailyLimit: per-minute limits are not daily', () => {
  // These must stay retriable. Treating a per-minute limit as permanent would
  // give up on something that clears in seconds.
  assert.equal(isDailyLimit('Rate limit reached on tokens per minute (TPM): Limit 12000'), false);
  assert.equal(isDailyLimit('Quota exceeded for metric: generate_content_free_tier_requests'), false);
  assert.equal(isDailyLimit('please slow down'), false);
});

// --- parseVerdict ------------------------------------------------------------

const good = '{"kind":"cosmetic","confidence":0.9,"reason":"only whitespace changed"}';

test('parseVerdict: plain JSON', () => {
  const r = parseVerdict(good);
  assert.equal(r.ok, true);
  assert.equal(r.ok && r.value.kind, 'cosmetic');
  assert.equal(r.ok && r.value.confidence, 0.9);
});

test('parseVerdict: fenced JSON', () => {
  // response_format: json_object is a request, not a promise. Small models
  // wrap replies in fences and Ollama ignores the field entirely.
  assert.equal(parseVerdict('```json\n' + good + '\n```').ok, true);
  assert.equal(parseVerdict('```\n' + good + '\n```').ok, true);
});

test('parseVerdict: JSON buried in prose', () => {
  const r = parseVerdict(`Sure! Here is my analysis.\n\n${good}\n\nHope that helps.`);
  assert.equal(r.ok, true);
  assert.equal(r.ok && r.value.kind, 'cosmetic');
});

test('parseVerdict: rejects a wrong kind', () => {
  const r = parseVerdict('{"kind":"COSMETIC","confidence":0.9,"reason":"x"}');
  assert.equal(r.ok, false);
  // The error text is fed straight back to the model as a repair instruction,
  // so it has to name the field and show what arrived.
  assert.match(r.ok === false ? r.error : '', /kind/);
});

test('parseVerdict: rejects out-of-range confidence', () => {
  assert.equal(parseVerdict('{"kind":"cosmetic","confidence":90,"reason":"x"}').ok, false);
  assert.equal(parseVerdict('{"kind":"cosmetic","confidence":-1,"reason":"x"}').ok, false);
  assert.equal(parseVerdict('{"kind":"cosmetic","confidence":"high","reason":"x"}').ok, false);
});

test('parseVerdict: rejects an empty reason', () => {
  // A verdict with no reason renders as a blank explanation, which is worse
  // than an error: it looks like an answer.
  assert.equal(parseVerdict('{"kind":"cosmetic","confidence":0.9,"reason":"  "}').ok, false);
  assert.equal(parseVerdict('{"kind":"cosmetic","confidence":0.9}').ok, false);
});

test('parseVerdict: rejects non-JSON', () => {
  assert.equal(parseVerdict('I think this commit is cosmetic.').ok, false);
  assert.equal(parseVerdict('').ok, false);
  assert.equal(parseVerdict('{ not json ]').ok, false);
});

test('parseVerdict: a long reason is truncated, not rejected', () => {
  const r = parseVerdict(`{"kind":"semantic","confidence":0.5,"reason":"${'x'.repeat(400)}"}`);
  assert.equal(r.ok, true);
  assert.ok(r.ok && r.value.reason.length <= 200);
});

// --- parseHunks --------------------------------------------------------------

test('parseHunks: takes the post-image path from a rename', () => {
  const hunks = parseHunks(
    ['diff --git a/old/path.js b/new/path.js', '@@ -1,1 +1,1 @@', '-const a = 1;', '+const a = 2;'].join('\n'),
  );
  assert.equal(hunks.length, 1);
  assert.equal(hunks[0]?.file, 'new/path.js');
});

test('parseHunks: --- and +++ markers are not content', () => {
  // They start with the same characters as added and removed lines, so they
  // have to be skipped before the +/- checks or every file shows a phantom
  // added and removed line.
  const hunks = parseHunks(
    [
      'diff --git a/f.js b/f.js',
      '--- a/f.js',
      '+++ b/f.js',
      '@@ -1,1 +1,1 @@',
      '-old',
      '+new',
    ].join('\n'),
  );
  assert.deepEqual(hunks[0]?.added, ['new']);
  assert.deepEqual(hunks[0]?.removed, ['old']);
});

test('parseHunks: context lines are neither added nor removed', () => {
  const hunks = parseHunks(
    ['diff --git a/f.js b/f.js', '@@ -1,3 +1,3 @@', ' unchanged', '-old', '+new', ' also unchanged'].join('\n'),
  );
  assert.deepEqual(hunks[0]?.added, ['new']);
  assert.deepEqual(hunks[0]?.removed, ['old']);
});

test('parseHunks: several hunks in one file', () => {
  const hunks = parseHunks(
    ['diff --git a/f.js b/f.js', '@@ -1,1 +1,1 @@', '+a', '@@ -10,1 +10,1 @@', '+b'].join('\n'),
  );
  assert.equal(hunks.length, 2);
  assert.deepEqual(hunks[0]?.added, ['a']);
  assert.deepEqual(hunks[1]?.added, ['b']);
});

test('parseHunks: empty patch yields no hunks', () => {
  // A merge commit shows no diff by default, and that must not throw.
  assert.deepEqual(parseHunks(''), []);
});
