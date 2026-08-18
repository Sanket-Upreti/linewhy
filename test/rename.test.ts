/**
 * The detector's job is to be *wrong rarely*, not to be right often.
 *
 * A missed rename costs one eval case. A false rename tells the model a
 * behaviour change is only a name change, and the descent peels past the
 * commit it was sent to find. Most of these cases are therefore negatives.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { identifierSubstitutions } from '../src/rename.ts';

test('finds the swap that explains a novel line', () => {
  // The shape `git log -L` actually produces for fixture scenario B: the
  // declaration appears only on the removed side, so the added line looks new.
  const added = ['  const delay = baseDelayMs * 2 ** attempt;'];
  const removed = ['export function retryDelay(attempt, baseMs = 200) {', '  const delay = baseMs * 2 ** attempt;'];

  assert.deepEqual(identifierSubstitutions(added, removed), [{ from: 'baseMs', to: 'baseDelayMs' }]);
});

test('ignores whitespace, the way novelLines does', () => {
  const added = ['const   delay=baseDelayMs*attempt;'];
  const removed = ['  const delay = baseMs * attempt;'];

  assert.deepEqual(identifierSubstitutions(added, removed), [{ from: 'baseMs', to: 'baseDelayMs' }]);
});

test('a different function called is not a rename', () => {
  const added = ['  const n = parseFloat(raw);'];
  const removed = ['  const n = parseInt(raw);'];

  assert.deepEqual(identifierSubstitutions(added, removed), []);
});

test('a different property read is not a rename', () => {
  const added = ['  const bound = Math.max(delay, cap);'];
  const removed = ['  const bound = Math.min(delay, cap);'];

  assert.deepEqual(identifierSubstitutions(added, removed), []);
});

test('a different element rendered is not a rename', () => {
  // Both found on a private repo's real history before tags were excluded.
  assert.deepEqual(identifierSubstitutions(['        </tr>'], ['    </td>']), []);
  assert.deepEqual(identifierSubstitutions(['          </div>'], ['          </Link>']), []);
  assert.deepEqual(identifierSubstitutions(['  <section className="x">'], ['  <article className="x">']), []);
});

test('a rename beside a less-than still counts', () => {
  // The tag test is deliberately adjacency-only so this survives it.
  const added = ['  if (attempt < maxAttempts) retry();'];
  const removed = ['  if (attempt < maxRetries) retry();'];

  assert.deepEqual(identifierSubstitutions(added, removed), [{ from: 'maxRetries', to: 'maxAttempts' }]);
});

test('a changed literal is not a rename', () => {
  const added = ['  timeoutMs: 15_000,'];
  const removed = ['  timeoutMs: 5_000,'];

  assert.deepEqual(identifierSubstitutions(added, removed), []);
});

test('a changed operator is not a rename', () => {
  const added = ['  const delay = baseMs * 2 ** attempt;'];
  const removed = ['  const delay = baseMs * attempt;'];

  assert.deepEqual(identifierSubstitutions(added, removed), []);
});

test('a changed keyword is not a rename', () => {
  const added = ['  let delay = baseMs;'];
  const removed = ['  const delay = baseMs;'];

  assert.deepEqual(identifierSubstitutions(added, removed), []);
});

test('contradictory swaps discard the whole story', () => {
  // `total` cannot have become two different things in one commit. Something
  // else is going on, and the detector should decline to explain it.
  const added = ['  const a = sum + tax;', '  const b = amount + tax;'];
  const removed = ['  const a = total + tax;', '  const b = total + tax;'];

  assert.deepEqual(identifierSubstitutions(added, removed), []);
});

test('a whole line of new names is not a rename', () => {
  const added = ['  const y = c + d;'];
  const removed = ['  const x = a + b;'];

  assert.deepEqual(identifierSubstitutions(added, removed), []);
});

test('reports nothing when nothing is novel', () => {
  const added = ['    const delay = baseMs * attempt;'];
  const removed = ['  const delay = baseMs * attempt;'];

  assert.deepEqual(identifierSubstitutions(added, removed), []);
});

test('two names renamed at once still counts', () => {
  const added = ['  const delay = baseDelayMs * tryCount;'];
  const removed = ['  const delay = baseMs * attempt;'];

  assert.deepEqual(identifierSubstitutions(added, removed), [
    { from: 'baseMs', to: 'baseDelayMs' },
    { from: 'attempt', to: 'tryCount' },
  ]);
});

test('prefers the removed line needing the fewest swaps', () => {
  const added = ['  const delay = baseDelayMs * attempt;'];
  const removed = ['  const delay = baseMs * tries;', '  const delay = baseMs * attempt;'];

  assert.deepEqual(identifierSubstitutions(added, removed), [{ from: 'baseMs', to: 'baseDelayMs' }]);
});
