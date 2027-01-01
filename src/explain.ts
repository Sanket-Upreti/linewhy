/**
 * `linewhy what` -- plain-language description of a piece of code.
 *
 * A different question from `why`, deliberately kept a different command.
 * `why` is archaeology: which commit decided this. `what` is comprehension:
 * what does this receive, do, and return. They failed to be the same feature
 * because the classifier's `reason` field is a justification for a binary
 * verdict, capped at a sentence, produced from a diff hunk -- asked to explain
 * a function it has never been shown, the best it can honestly manage is to
 * restate the diff.
 *
 * So this sends the enclosing block instead, and asks a question that has a
 * useful answer.
 */

import { type ModelConfig, chat } from './model.ts';
import type { Scope } from './scope.ts';

/** Bound the prompt. A block longer than this is summarised from its head. */
export const MAX_SCOPE_LINES = 200;

const SYSTEM_PROMPT = `You explain a piece of code to someone who has to work on it today.

You are given one block of code and told which line inside it the reader asked about.

Write for someone competent who has not read this file. Describe what is there. Do not review it, do not suggest improvements, do not praise it.

Rules that matter:

1. Be concrete. Name the actual parameters, fields, and return values. "Takes an input and a discount value" is useless next to "takes c (sku, name, price, quantity, tax) and discount as a FRACTION, not a percentage".

2. Say the units and the shapes. Whether a number is a fraction or a percentage, whether a duration is seconds or milliseconds, whether a collection is sorted, whether a value can be null. These are what people get wrong.

3. Only describe what is in the code. If the block calls something not shown, say what it is used for, not what you assume it does inside. Never invent a field that is not there.

4. "notes" is for things a reader would otherwise discover the hard way: a value computed twice, a silent truncation, an early return that skips work below, an assumption about ordering. Leave it empty rather than padding it. Do not put opinions there.

5. If the block is not a function -- a constant, a config object, a type -- then "receives" and "returns" should be empty and "does" should describe what the value is and where it is used.

Reply with JSON and nothing else:
{
  "summary": "one sentence, under 120 characters, saying what this is for",
  "receives": ["name -- type, units, and what it means"],
  "does": ["one step per entry, in the order the code does them"],
  "returns": "what comes back, with its shape -- or \\"nothing\\" ",
  "notes": ["things that would surprise a reader"]
}`;

export type Explanation = {
  summary: string;
  receives: string[];
  does: string[];
  returns: string;
  notes: string[];
};

export function buildExplainPrompt(scope: Scope, file: string, target: number): string {
  const numbered = scope.lines.map((line, i) => {
    const n = scope.start + i;
    return `${String(n).padStart(5)}${n === target ? ' >' : '  '}${line}`;
  });

  return [
    `FILE  ${file}`,
    `THE READER ASKED ABOUT LINE ${target}, marked with >`,
    scope.how === 'window'
      ? 'NOTE: no enclosing function was found, so this is the surrounding lines.'
      : `ENCLOSING BLOCK  ${scope.signature}`,
    '',
    'CODE',
    numbered.join('\n'),
  ].join('\n');
}

const asStrings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim())
    : [];

/**
 * Same posture as parseVerdict: the reply is validated, not trusted, and the
 * error strings are written to be handed back to the model as a repair note.
 */
export function parseExplanation(
  text: string,
): { ok: true; value: Explanation } | { ok: false; error: string } {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = fenced?.[1] ?? text;

  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end <= start) return { ok: false, error: 'no JSON object found in the reply' };

  let raw: unknown;
  try {
    raw = JSON.parse(body.slice(start, end + 1));
  } catch (err) {
    return { ok: false, error: `the JSON did not parse: ${(err as Error).message}` };
  }
  if (typeof raw !== 'object' || raw === null) return { ok: false, error: 'the JSON was not an object' };

  const obj = raw as Record<string, unknown>;
  const summary = typeof obj['summary'] === 'string' ? obj['summary'].trim() : '';
  if (summary === '') return { ok: false, error: '"summary" must be a non-empty string' };

  const does = asStrings(obj['does']);
  if (does.length === 0) {
    return { ok: false, error: '"does" must be a non-empty array of strings, one step per entry' };
  }

  const returns = typeof obj['returns'] === 'string' ? obj['returns'].trim() : '';

  return {
    ok: true,
    value: {
      summary: summary.slice(0, 200),
      receives: asStrings(obj['receives']),
      does,
      returns: returns === '' ? 'nothing' : returns,
      notes: asStrings(obj['notes']),
    },
  };
}

export async function explain(
  scope: Scope,
  file: string,
  target: number,
  cfg: ModelConfig,
): Promise<{ explanation: Explanation; ms: number; attempts: number }> {
  const started = Date.now();
  const prompt = buildExplainPrompt(scope, file, target);
  let user = prompt;
  let lastError = 'unknown';

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const result = await chat({ system: SYSTEM_PROMPT, user, maxTokens: 900 }, cfg);
    const parsed = parseExplanation(result.text);
    if (parsed.ok) {
      return { explanation: parsed.value, ms: Date.now() - started, attempts: attempt };
    }
    lastError = parsed.error;
    user = [
      prompt,
      '',
      'Your previous reply could not be used.',
      `Problem: ${lastError}`,
      'Reply again with ONLY the JSON object. No prose, no code fences.',
    ].join('\n');
  }

  throw new Error(`could not read the explanation: ${lastError}`);
}
