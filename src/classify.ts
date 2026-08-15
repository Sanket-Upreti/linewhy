/**
 * Is this commit responsible for what the line *means*, or did it just move
 * the text around?
 *
 * This is the highest-leverage decision in the whole tool and v0.1 answers it
 * with heuristics, which is the honest starting point: the signals below are
 * legible, they cost nothing, and they establish the shape of the answer. They
 * also fail in predictable ways — a formatter commit that sneaks in one real
 * change, a `refactor:` that was actually a behaviour fix — and watching them
 * fail on your own repos is the argument for v0.2.
 *
 * v0.2 replaces `heuristicClassifier` with a model call behind the same
 * `Classifier` signature. Nothing else in the pipeline moves.
 */

import type { Classifier, ClassifyInput, Signal, Verdict } from './types.ts';

/** Above this many files, a commit is doing something broader than this line. */
export const BULK_FILE_COUNT = 25;

const BOT_AUTHOR = /\[bot\]|dependabot|renovate|greenkeeper/i;

/** Conventional-commit types that rarely carry a decision. */
const HOUSEKEEPING_TYPE = /^(chore|style|ci|build|docs|test|revert)(\([^)]*\))?!?:/i;

/** Conventional-commit types that usually do. */
const SUBSTANTIVE_TYPE = /^(fix|feat|perf)(\([^)]*\))?!?:/i;

const FORMATTER_WORDS =
  /\b(prettier|eslint|biome|gofmt|rustfmt|black|lint(ing|er)?|re-?format(ting|ted)?|whitespace|indentation|trailing\s+(comma|space)|typos?|spelling|rename[ds]?|moved?\s+files?|sort\s+imports)\b/i;

const COMMENT_LINE = /^\s*(\/\/|\/\*|\*\/|\*|#|--|<!--|"""|''')/;

function nonBlank(lines: string[]): string[] {
  return lines.filter((l) => l.trim() !== '');
}

/** A line's identity ignoring layout, for comparing across a reformat. */
function key(line: string): string {
  return line.replace(/\s+/g, '');
}

/**
 * The lines that are genuinely new in the traced range.
 *
 * Comparing the added and removed blocks wholesale does not work: `git log -L`
 * scopes the post-image to the traced range but emits a wider pre-image, so a
 * one-line reindent arrives as "1 added, 3 removed" and looks like a rewrite.
 * The question that survives that asymmetry is narrower — did any line appear
 * that was not already there in some form?
 */
export function novelLines(added: string[], removed: string[]): string[] {
  const before = new Set(removed.map(key).filter((k) => k !== ''));
  return added.filter((line) => {
    const k = key(line);
    return k !== '' && !before.has(k);
  });
}

/**
 * Combine independent votes without letting three weak signals outrank one
 * strong one, and without any single score running away past 1.
 */
function noisyOr(weights: number[]): number {
  return 1 - weights.reduce((acc, w) => acc * (1 - w), 1);
}

export function detectSignals({ commit, shape }: ClassifyInput): Signal[] {
  const signals: Signal[] = [];

  const added = commit.hunks.flatMap((h) => h.added);
  const removed = commit.hunks.flatMap((h) => h.removed);
  const novel = nonBlank(novelLines(added, removed));

  if (shape.isMerge) {
    signals.push({
      name: 'merge',
      votes: 'cosmetic',
      weight: 0.9,
      detail: `merge of ${commit.parents.length} parents`,
    });
  }

  if (shape.isRoot) {
    signals.push({
      name: 'root-commit',
      votes: 'semantic',
      weight: 0.5,
      detail: 'initial commit — history ends here',
    });
  }

  // Strongest cosmetic signal available: every line in the traced range was
  // already there, just laid out differently.
  if (nonBlank(added).length > 0 && novel.length === 0) {
    signals.push({
      name: 'no-new-content',
      votes: 'cosmetic',
      weight: 0.9,
      detail: 'traced lines already existed, ignoring whitespace',
    });
  }

  if (novel.length > 0 && novel.every((l) => COMMENT_LINE.test(l))) {
    signals.push({
      name: 'comment-only',
      votes: 'cosmetic',
      weight: 0.6,
      detail: 'only comment lines are new in the traced range',
    });
  }

  if (BOT_AUTHOR.test(commit.author)) {
    signals.push({
      name: 'bot-author',
      votes: 'cosmetic',
      weight: 0.8,
      detail: `authored by ${commit.author}`,
    });
  }

  if (HOUSEKEEPING_TYPE.test(commit.subject)) {
    signals.push({
      name: 'housekeeping-type',
      votes: 'cosmetic',
      weight: 0.65,
      detail: 'conventional-commit type rarely carries a decision',
    });
  }

  const formatterMatch = FORMATTER_WORDS.exec(commit.subject);
  if (formatterMatch) {
    signals.push({
      name: 'formatter-subject',
      votes: 'cosmetic',
      weight: 0.75,
      detail: `subject mentions "${formatterMatch[0]}"`,
    });
  }

  if (shape.filesChanged >= BULK_FILE_COUNT) {
    signals.push({
      name: 'bulk-change',
      votes: 'cosmetic',
      weight: 0.5,
      detail: `${shape.filesChanged} files changed — too broad to be about this line`,
    });
  }

  if (shape.filesChanged > 1 && shape.renames / shape.filesChanged > 0.5) {
    signals.push({
      name: 'mostly-renames',
      votes: 'cosmetic',
      weight: 0.7,
      detail: `${shape.renames} of ${shape.filesChanged} paths were renames`,
    });
  }

  if (SUBSTANTIVE_TYPE.test(commit.subject)) {
    signals.push({
      name: 'substantive-type',
      votes: 'semantic',
      weight: 0.65,
      detail: 'conventional-commit type implies a behaviour change',
    });
  }

  // The baseline vote: real code arrived here that was not here before. Fires
  // on nearly every genuine edit, which is the point — cosmetic signals have
  // to actually outweigh it.
  const novelCode = novel.filter((l) => !COMMENT_LINE.test(l));
  if (novelCode.length > 0) {
    signals.push({
      name: 'code-changed',
      votes: 'semantic',
      weight: 0.6,
      detail: `${novelCode.length} new line${novelCode.length === 1 ? '' : 's'} of code in the traced range`,
    });
  } else if (nonBlank(added).length === 0 && nonBlank(removed).length > 0) {
    signals.push({
      name: 'lines-removed',
      votes: 'semantic',
      weight: 0.55,
      detail: 'the traced lines were deleted here',
    });
  }

  return signals;
}

export function scoreSignals(signals: Signal[]): Verdict {
  const cosmetic = noisyOr(signals.filter((s) => s.votes === 'cosmetic').map((s) => s.weight));
  const semantic = noisyOr(signals.filter((s) => s.votes === 'semantic').map((s) => s.weight));

  // No evidence either way: stop rather than descend. Showing a commit that
  // might be the wrong one beats burying the real answer under a deeper dig.
  if (cosmetic === 0 && semantic === 0) {
    return { kind: 'semantic', confidence: 0.5, signals };
  }

  const kind = cosmetic > semantic ? 'cosmetic' : 'semantic';
  const winner = Math.max(cosmetic, semantic);
  // Share of total evidence, so two evenly matched sides read as ~0.5 rather
  // than as high confidence for whichever edged ahead.
  const confidence = winner / (cosmetic + semantic);

  return { kind, confidence, signals };
}

export const heuristicClassifier: Classifier = async (input) => {
  return { ...scoreSignals(detectSignals(input)), source: 'heuristic' };
};
