/**
 * A second opinion on every commit.
 *
 * The first judge still decides. The second one sees the same evidence but not
 * the first answer, because a judge that knows the answer tends to agree with
 * it. Agreement is not proof: both can be wrong. Disagreement is the useful
 * part, because it shows which commit a person should read.
 */

import type { Classifier } from './types.ts';

export function makeCheckedClassifier(opts: {
  decide: Classifier;
  check: Classifier;
  by: string;
}): Classifier {
  const { decide, check, by } = opts;

  return async (input) => {
    const [verdict, second] = await Promise.all([
      decide(input),
      check(input).catch((err: Error) => err),
    ]);

    // A check that did not happen must not look like a check that passed.
    if (second instanceof Error) return { ...verdict, check: { by, error: second.message } };

    return {
      ...verdict,
      check: {
        by,
        kind: second.kind,
        confidence: second.confidence,
        detail: second.signals[0]?.detail ?? '',
      },
    };
  };
}
