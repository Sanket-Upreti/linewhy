/**
 * The model classifier.
 *
 * Same `Classifier` signature as the heuristics, so `descend()` cannot tell
 * them apart. What changes is that judgement now comes from a model, which
 * means three new problems: the prompt has to describe the evidence honestly,
 * the output has to be validated because a schema request is not a guarantee,
 * and the whole thing has to degrade rather than crash when a free tier says no.
 */

import { novelLines } from './classify.ts';
import { identifierSubstitutions } from './rename.ts';
import { askJev } from './jev.ts';
import { type ChatResult, type ModelConfig, chat } from './model.ts';
import type { Classifier, ClassifyInput, Verdict } from './types.ts';

/** Keep one commit's evidence bounded. Long diffs are usually bulk sweeps. */
export const MAX_DIFF_LINES = 120;

/**
 * The worked examples must not resemble any case in `test/cases.json`.
 *
 * They did, for a while, and it was invisible: the first example was
 * `src/auth/session.js:3` with `refreshWindowMs: 90_000`, which is
 * `prettier-over-fix` verbatim, and the second was `src/http/retry.js` with
 * `base * 2 ** attempt`, which is `rename-over-fix` one identifier away. Two of
 * eight cases were being scored partly on recall.
 *
 * It surfaced when `qwen2.5-coder:3b` answered the rename case with *"the
 * subject says refactor but the behaviour changed"* — the second example's
 * reason, near-verbatim, about a commit whose subject is "Give the base delay a
 * clearer name" and contains no such word. A small model copies the nearest
 * example instead of reading the evidence, so a colliding example is not just
 * an inflated score, it is a wrong answer the rules cannot reach.
 *
 * Every example here is therefore a different file, language and domain from
 * anything the eval traces.
 *
 * Three is deliberate; a fourth was tried and reverted. De-colliding left two
 * cosmetic examples to one semantic, and the 3B started calling real fixes
 * cosmetic — *"Only the padding logic changed; the traced line is identical
 * apart from the padding function call"*, which says the logic changed and then
 * labels it cosmetic, in the first example's phrasing. Adding a balancing
 * semantic example (`sort.Slice` to `sort.SliceStable`) did not fix that and
 * cost the rename case instead, 4/4 to 0/4: it is also a one-token change, so
 * the 3B copied it for the rename. Every example is a magnet for whatever most
 * resembles it, and adding one to fix a case moves the failure rather than
 * removing it. Change these only with `test/eval.ts --runs 3` on every provider.
 */
const SYSTEM_PROMPT = `You decide whether one git commit is responsible for what a specific range of lines MEANS.

Answer "semantic" when the commit changed what those lines do: a value, a condition, a call, an argument, control flow, an exported shape, an error path.

Answer "cosmetic" when it only changed how they look or where they live: reindentation, reformatting, a pure rename with no behaviour change, comment edits, lint fixes, or a bulk sweep that happened to include them.

Rules that matter:

1. Judge ONLY the traced range. A commit can be semantic elsewhere in the tree and cosmetic here. You are told which lines are traced; ignore the rest.

2. The diff is lopsided. It comes from \`git log -L\`, which scopes the added side to the traced range but shows a WIDER removed side. Lines can look deleted when they were only pushed out of the window. The NOVEL LINES section lists what genuinely appeared, computed with whitespace ignored. Trust it over your own reading of the diff.

3. The subject line is a hint, not evidence. Authors mislabel. A commit titled "refactor" that changes a number changed behaviour. A commit titled "fix" that only reindents did not.

4. If you cannot decide, answer "semantic" with low confidence. Stopping the search on a commit that might be wrong is better than digging straight past the right one.

5. Appearance is not behaviour. A CSS class, colour, cursor, label, or wrapper element changes how something LOOKS; that is cosmetic here even though a user would notice it. Behaviour means what the code COMPUTES or DECIDES: a value, a condition, a call, control flow, an error path.

6. RENAMED IDENTIFIERS lists name swaps that make a novel line identical to a line that was removed — the line is unchanged apart from those names. If it lists any, answer "cosmetic": the range computes exactly what it computed before, and a name is not a decision. If it says (none), this rule tells you nothing either way.

Reply with JSON and nothing else:
{"kind": "cosmetic" | "semantic", "confidence": 0.0-1.0, "reason": "one sentence, under 140 characters, about this commit and this range"}

Three worked examples. The removed side comes first, as it does in the real input.

INPUT:
COMMIT
  subject: chore: run prettier across src/
  files changed: 12 (0 renames)
TRACED RANGE
  src/config/limits.ts:5
DIFF
@@ -4,3 +5,1 @@
-  maxUploadBytes: 5_000_000,
-  maxConcurrentJobs: 4,
-  region: "eu-west-1",
+    maxConcurrentJobs: 4,
NOVEL LINES
  (none)
RENAMED IDENTIFIERS
  (none)
OUTPUT:
{"kind":"cosmetic","confidence":0.95,"reason":"Only indentation changed; the traced line is identical apart from leading whitespace."}

INPUT:
COMMIT
  subject: refactor: simplify the upload guard
  files changed: 2 (0 renames)
TRACED RANGE
  src/upload/guard.py:8
DIFF
@@ -6,2 +8,1 @@
-    if not user.verified and not user.trusted:
+    if not user.verified:
NOVEL LINES
  + if not user.verified:
RENAMED IDENTIFIERS
  (none)
OUTPUT:
{"kind":"semantic","confidence":0.9,"reason":"The guard lost a clause, so trusted users are now rejected too; the subject calls it a simplification."}

INPUT:
COMMIT
  subject: Use a clearer name for the window size
  files changed: 1 (0 renames)
TRACED RANGE
  src/stats/rolling.rs:12
DIFF
@@ -10,2 +12,1 @@
-fn rolling_mean(values: &[f64], n: usize) -> f64 {
-    let head = &values[values.len() - n..];
+    let head = &values[values.len() - window..];
NOVEL LINES
  + let head = &values[values.len() - window..];
RENAMED IDENTIFIERS
  n -> window
OUTPUT:
{"kind":"cosmetic","confidence":0.9,"reason":"The window length is only spelled differently; the slice taken is the same one."}`;

export function buildPrompt(input: ClassifyInput): string {
  const { commit, shape, target } = input;
  const range = target.start === target.end ? `${target.start}` : `${target.start}-${target.end}`;

  const diffLines: string[] = [];
  for (const hunk of commit.hunks) {
    diffLines.push(hunk.header);
    for (const line of hunk.removed) diffLines.push(`-${line}`);
    for (const line of hunk.added) diffLines.push(`+${line}`);
  }

  const shown = diffLines.slice(0, MAX_DIFF_LINES);
  if (diffLines.length > shown.length) {
    shown.push(`… ${diffLines.length - shown.length} more diff lines omitted`);
  }

  const added = commit.hunks.flatMap((h) => h.added);
  const removed = commit.hunks.flatMap((h) => h.removed);
  const novel = novelLines(added, removed).filter((l) => l.trim() !== '');

  const novelBlock =
    novel.length === 0
      ? '  (none)'
      : novel
          .slice(0, 40)
          .map((l) => `  +${l}`)
          .join('\n');

  // Reported even when empty. An explicit "(none)" is a claim the detector
  // looked and found nothing; a missing section is just a missing section, and
  // rule 6 needs to know the difference.
  const renames = identifierSubstitutions(added, removed);
  const renameBlock =
    renames.length === 0
      ? '  (none)'
      : renames.map((r) => `  ${r.from} -> ${r.to}`).join('\n');

  return [
    'COMMIT',
    `  subject: ${commit.subject}`,
    `  author: ${commit.author}`,
    `  date: ${commit.date.slice(0, 10)}`,
    `  files changed: ${shape.filesChanged} (${shape.renames} renames)`,
    `  parents: ${commit.parents.length}`,
    '',
    'TRACED RANGE',
    `  ${target.file}:${range}`,
    '',
    'DIFF  (from `git log -L`; the removed side may be wider than the range)',
    shown.join('\n'),
    '',
    'NOVEL LINES  (present after, absent before, ignoring whitespace)',
    novelBlock,
    '',
    'RENAMED IDENTIFIERS  (swaps that make a novel line identical to a removed one)',
    renameBlock,
  ].join('\n');
}

type ParsedVerdict = { kind: 'cosmetic' | 'semantic'; confidence: number; reason: string };

/**
 * Pull a verdict out of whatever the model actually said.
 *
 * `response_format: json_object` is a request, not a promise — small models
 * still wrap output in prose or fences, and Ollama ignores the field entirely.
 * The error strings here are written to be fed straight back to the model,
 * because that is what the repair attempt does with them.
 */
export function parseVerdict(text: string): { ok: true; value: ParsedVerdict } | { ok: false; error: string } {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = fenced?.[1] ?? text;

  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end <= start) {
    return { ok: false, error: 'no JSON object found in the reply' };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(body.slice(start, end + 1));
  } catch (err) {
    return { ok: false, error: `the JSON did not parse: ${(err as Error).message}` };
  }

  if (typeof raw !== 'object' || raw === null) {
    return { ok: false, error: 'the JSON was not an object' };
  }
  const obj = raw as Record<string, unknown>;

  if (obj['kind'] !== 'cosmetic' && obj['kind'] !== 'semantic') {
    return { ok: false, error: `"kind" must be exactly "cosmetic" or "semantic", got ${JSON.stringify(obj['kind'])}` };
  }

  const confidence = Number(obj['confidence']);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    return { ok: false, error: `"confidence" must be a number between 0 and 1, got ${JSON.stringify(obj['confidence'])}` };
  }

  const reason = typeof obj['reason'] === 'string' ? obj['reason'].trim() : '';
  if (reason === '') {
    return { ok: false, error: '"reason" must be a non-empty string' };
  }

  return {
    ok: true,
    value: { kind: obj['kind'], confidence, reason: reason.slice(0, 200) },
  };
}

export type ModelClassifierOptions = {
  /** Used when the model cannot produce a usable answer. */
  fallback?: Classifier;
  /** Total requests allowed per commit, including the repair attempt. */
  maxParseAttempts?: number;
  /** Receives every exchange, for debugging prompts. */
  onExchange?: (info: { prompt: string; result: ChatResult; parseError?: string }) => void;
};

export function makeModelClassifier(cfg: ModelConfig, opts: ModelClassifierOptions = {}): Classifier {
  const maxParseAttempts = opts.maxParseAttempts ?? 2;

  return async (input: ClassifyInput): Promise<Verdict> => {
    const started = Date.now();
    const prompt = buildPrompt(input);
    let user = prompt;
    let lastError = 'unknown';

    const accept = (value: ParsedVerdict, attempts: number): Verdict => ({
      kind: value.kind,
      confidence: value.confidence,
      source: 'model',
      ms: Date.now() - started,
      attempts,
      signals: [
        { name: 'model', votes: value.kind, weight: value.confidence, detail: value.reason },
      ],
    });

    // Jev returns probabilities, so there is no text to parse or repair.
    const decides = cfg.provider.api === 'jev';
    if (decides) {
      try {
        return accept(await askJev(input, cfg), 1);
      } catch (err) {
        lastError = (err as Error).message;
      }
    }

    for (let attempt = 1; !decides && attempt <= maxParseAttempts; attempt += 1) {
      let result: ChatResult;
      try {
        result = await chat({ system: SYSTEM_PROMPT, user }, cfg);
      } catch (err) {
        lastError = (err as Error).message;
        break;
      }

      const parsed = parseVerdict(result.text);
      if (parsed.ok) {
        opts.onExchange?.({ prompt: user, result });
        return accept(parsed.value, attempt);
      }

      lastError = parsed.error;
      opts.onExchange?.({ prompt: user, result, parseError: parsed.error });

      // Repair rather than retry: the model sees its own broken output and
      // what was wrong with it. A bare retry just rolls the dice again.
      user = [
        prompt,
        '',
        'Your previous reply could not be used.',
        `Reply was: ${result.text.slice(0, 300)}`,
        `Problem: ${lastError}`,
        'Reply again with ONLY the JSON object. No prose, no code fences.',
      ].join('\n');
    }

    if (opts.fallback) {
      const verdict = await opts.fallback(input);
      return {
        ...verdict,
        source: 'model-fallback',
        ms: Date.now() - started,
        attempts: maxParseAttempts,
        signals: [
          {
            name: 'model-unavailable',
            votes: verdict.kind,
            weight: 0,
            detail: `fell back to heuristics: ${lastError}`,
          },
          ...verdict.signals,
        ],
      };
    }

    throw new Error(`model classification failed: ${lastError}`);
  };
}
