/**
 * The judgement layer, minus the model.
 *
 * novelLines() is the function the whole descent rests on: it decides what
 * "changed" means, and both classifiers consume its answer. scoreSignals()
 * decides how evidence combines. Neither touches the network, so both are
 * cheap to pin down exactly.
 *
 *   node --test test/
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BULK_FILE_COUNT, detectSignals, novelLines, scoreSignals } from '../src/classify.ts';
import type { ClassifyInput, Commit, CommitShape, Signal } from '../src/types.ts';

// --- novelLines --------------------------------------------------------------

test('novelLines: a pure reindent introduces nothing', () => {
  // The lopsided hunk. `git log -L` scopes the added side to the traced range
  // but emits a wider removed side, so a one-line reindent arrives as "1 added,
  // 3 removed". Comparing the blocks wholesale reads that as a rewrite; asking
  // "did any line appear that was not already here" reads it correctly.
  const added = ['    refreshWindowMs: 90_000,'];
  const removed = ['  cookieName: "sid",', '  refreshWindowMs: 90_000,', '  sameSite: "lax",'];
  assert.deepEqual(novelLines(added, removed), []);
});

test('novelLines: a real change is novel', () => {
  assert.deepEqual(
    novelLines(['  const delay = base * 2 ** attempt;'], ['  const delay = base * attempt;']),
    ['  const delay = base * 2 ** attempt;'],
  );
});

test('novelLines: whitespace is squashed, not just trimmed', () => {
  // Internal runs of whitespace have to collapse too, or a formatter that
  // changes spacing around operators looks like new code.
  assert.deepEqual(novelLines(['const  a   =  1;'], ['const a = 1;']), []);
});

test('novelLines: blank lines are never novel', () => {
  assert.deepEqual(novelLines(['', '   '], []), []);
});

test('novelLines: added with nothing removed is all novel', () => {
  assert.deepEqual(novelLines(['a();'], []), ['a();']);
});

test('novelLines: reordering existing lines introduces nothing', () => {
  assert.deepEqual(novelLines(['b();', 'a();'], ['a();', 'b();']), []);
});

// --- scoreSignals ------------------------------------------------------------

const sig = (votes: 'cosmetic' | 'semantic', weight: number): Signal => ({
  name: 'test',
  votes,
  weight,
  detail: '',
});

test('scoreSignals: no evidence stops the descent', () => {
  // Deliberate: showing a commit that might be wrong beats digging past the
  // right one, so the no-signal default is semantic rather than cosmetic.
  const v = scoreSignals([]);
  assert.equal(v.kind, 'semantic');
  assert.equal(v.confidence, 0.5);
});

test('scoreSignals: one strong signal beats several weak ones', () => {
  // The point of noisy-OR over a sum. Three 0.3s reach ~0.657, which must not
  // outrank a single 0.9.
  const v = scoreSignals([
    sig('cosmetic', 0.9),
    sig('semantic', 0.3),
    sig('semantic', 0.3),
    sig('semantic', 0.3),
  ]);
  assert.equal(v.kind, 'cosmetic');
});

test('scoreSignals: nothing saturates to certainty', () => {
  const v = scoreSignals([sig('cosmetic', 0.9), sig('cosmetic', 0.9), sig('cosmetic', 0.9)]);
  assert.equal(v.kind, 'cosmetic');
  assert.ok(v.confidence <= 1, 'confidence must stay a probability');
});

test('scoreSignals: contested evidence reports middling confidence', () => {
  // A chore: commit that also carries real code should look uncertain rather
  // than claim either side.
  const v = scoreSignals([sig('cosmetic', 0.65), sig('semantic', 0.6)]);
  assert.ok(v.confidence < 0.7, `expected an unconfident verdict, got ${v.confidence}`);
});

test('scoreSignals: keeps the signals it was given', () => {
  // Every verdict has to be able to explain itself; the renderer prints these.
  const signals = [sig('cosmetic', 0.9)];
  assert.deepEqual(scoreSignals(signals).signals, signals);
});

// --- detectSignals -----------------------------------------------------------

const commit = (over: Partial<Commit> = {}): Commit => ({
  sha: 'a'.repeat(40),
  short: 'aaaaaaa',
  subject: 'Add a thing',
  author: 'Someone',
  date: '2026-08-16',
  parents: ['b'.repeat(40)],
  hunks: [{ file: 'f.js', header: '@@ -1,1 +1,1 @@', added: [], removed: [] }],
  ...over,
});

const shape = (over: Partial<CommitShape> = {}): CommitShape => ({
  filesChanged: 1,
  renames: 0,
  isMerge: false,
  isRoot: false,
  ...over,
});

const input = (c: Partial<Commit>, s: Partial<CommitShape> = {}): ClassifyInput => ({
  commit: commit(c),
  shape: shape(s),
  target: { file: 'f.js', start: 1, end: 1 },
});

const names = (i: ClassifyInput): string[] => detectSignals(i).map((s) => s.name);

test('detectSignals: a bot author votes cosmetic', () => {
  assert.ok(names(input({ author: 'dependabot[bot]' })).includes('bot-author'));
});

test('detectSignals: conventional types vote opposite ways', () => {
  assert.ok(names(input({ subject: 'chore: tidy up' })).includes('housekeeping-type'));
  assert.ok(names(input({ subject: 'fix: correct the offset' })).includes('substantive-type'));
});

test('detectSignals: a plain subject carries no type signal', () => {
  // Half the eval set exists because real repos do not use prefixes.
  const n = names(input({ subject: 'Give the base delay a clearer name' }));
  assert.ok(!n.includes('housekeeping-type'));
  assert.ok(!n.includes('substantive-type'));
});

test('detectSignals: bulk-change fires at the threshold, not below', () => {
  assert.ok(!names(input({}, { filesChanged: BULK_FILE_COUNT - 1 })).includes('bulk-change'));
  assert.ok(names(input({}, { filesChanged: BULK_FILE_COUNT })).includes('bulk-change'));
});

test('detectSignals: unchanged content votes cosmetic', () => {
  const i = input({
    hunks: [
      {
        file: 'f.js',
        header: '@@ -1,2 +1,1 @@',
        added: ['    a = 1;'],
        removed: ['  a = 1;', '  b = 2;'],
      },
    ],
  });
  const n = names(i);
  assert.ok(n.includes('no-new-content'));
  assert.ok(!n.includes('code-changed'));
});

test('detectSignals: new code votes semantic', () => {
  const i = input({
    hunks: [{ file: 'f.js', header: '@@ -1,1 +1,1 @@', added: ['a = 2;'], removed: ['a = 1;'] }],
  });
  assert.ok(names(i).includes('code-changed'));
});
