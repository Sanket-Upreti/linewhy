/**
 * The Jev classifier.
 *
 * Jev does not write text. It gets some data and a question with a fixed list
 * of answers, and returns a probability for each answer. That fits this job
 * better than a chat model does: there is no prose to parse and nothing to
 * repair, and the confidence is measured rather than invented by the model.
 *
 * The obvious question is "cosmetic or semantic?". Asking "what kind of change
 * is this?" is better, because Jev cannot explain itself. Each answer below
 * belongs to one side. The probabilities of a side are added up to decide, and
 * the most probable answer on that side becomes the reason that the user reads.
 */

import { novelLines } from './classify.ts';
import { type ModelConfig, ModelError, postJson } from './model.ts';
import { identifierSubstitutions } from './rename.ts';
import type { ClassifyInput, Signal } from './types.ts';

type Side = Signal['votes'];

/** Every option describes the traced range only. `says` is shown to the user. */
export const CHANGES: Record<string, { side: Side; ask: string; says: string }> = {
  layout: {
    side: 'cosmetic',
    ask: 'Only spaces, indentation, line breaks, quotes, semicolons or brackets changed. The code does the same as before.',
    says: 'only the layout changed',
  },
  rename: {
    side: 'cosmetic',
    ask: 'A variable, function or file got a different name. The code does the same as before.',
    says: 'only a name changed',
  },
  move: {
    side: 'cosmetic',
    ask: 'Existing code was moved to this place without a change to what it does.',
    says: 'the code only moved',
  },
  comment: {
    side: 'cosmetic',
    ask: 'Only comments or documentation changed.',
    says: 'only comments changed',
  },
  syntax: {
    side: 'cosmetic',
    ask: 'The same code is written in a newer or different syntax, for example var became const. The result is the same.',
    says: 'the same code in a different syntax',
  },
  appearance: {
    side: 'cosmetic',
    ask: 'Only a style class, a color, a cursor, a label or a wrapper element changed. The code computes and decides the same as before.',
    says: 'only the appearance changed',
  },
  value: {
    side: 'semantic',
    ask: 'A number, a text, a setting or a default that the code uses got a different value.',
    says: 'a value changed',
  },
  condition: {
    side: 'semantic',
    ask: 'A condition, a check, a loop or an error path was added, removed or changed.',
    says: 'a condition or a check changed',
  },
  logic: {
    side: 'semantic',
    ask: 'The code now calls, computes or returns something different.',
    says: 'the code does something different',
  },
  new_code: {
    side: 'semantic',
    ask: 'The line did not exist in any form before this commit. The commit wrote it for a feature or a fix.',
    says: 'the line was first written here',
  },
};

/**
 * Going past the right commit loses the answer, and stopping too early does
 * not. So go past a commit only when Jev is quite sure. 0.7 is the starting
 * point that its documentation gives.
 */
export const PEEL_AT = 0.7;

const MAX_DIFF_LINES = 120;

export function buildJevRequest(input: ClassifyInput, model: string): object {
  const { commit, shape, target } = input;
  const added = commit.hunks.flatMap((h) => h.added);
  const removed = commit.hunks.flatMap((h) => h.removed);

  return {
    model,
    state: {
      commit_message: commit.subject,
      files_changed: shape.filesChanged,
      traced_range: `${target.file}:${target.start}-${target.end}`,
      removed_lines: removed.slice(0, MAX_DIFF_LINES),
      added_lines: added.slice(0, MAX_DIFF_LINES),
      new_lines_ignoring_spaces: novelLines(added, removed).filter((l) => l.trim() !== '').slice(0, 40),
      renamed_identifiers: identifierSubstitutions(added, removed).map((r) => `${r.from} -> ${r.to}`),
    },
    questions: {
      change: {
        type: 'choice',
        instructions:
          'What did this git commit do to the lines in added_lines? ' +
          'removed_lines can include nearby lines that were not deleted, so trust ' +
          'new_lines_ignoring_spaces: when it is empty, no code is new. When ' +
          'renamed_identifiers is not empty, only those names changed. ' +
          'commit_message is a hint and can be wrong.',
        criteria: Object.fromEntries(Object.entries(CHANGES).map(([name, c]) => [name, c.ask])),
      },
    },
  };
}

/** Turn the probabilities into a side, a confidence and a reason. */
export function readJevAnswer(json: unknown): { kind: Side; confidence: number; reason: string } {
  const probabilities = (json as { answers?: { change?: { probabilities?: unknown } } } | null)
    ?.answers?.change?.probabilities;
  const entries = Object.entries((probabilities ?? {}) as Record<string, unknown>).filter(
    (e): e is [string, number] => Object.hasOwn(CHANGES, e[0]) && typeof e[1] === 'number' && e[1] >= 0,
  );
  const total = entries.reduce((sum, [, p]) => sum + p, 0);
  if (total <= 0) throw new ModelError('Jev returned no probabilities');

  const sideOf = (name: string) => (CHANGES[name] as { side: Side }).side;
  const share = (side: Side) =>
    entries.reduce((sum, [name, p]) => sum + (sideOf(name) === side ? p : 0), 0) / total;
  const says = (side: Side) => {
    const best = entries.filter(([name]) => sideOf(name) === side).sort((a, b) => b[1] - a[1])[0];
    return best === undefined ? '' : (CHANGES[best[0]] as { says: string }).says;
  };

  const cosmetic = share('cosmetic');
  if (cosmetic >= PEEL_AT) return { kind: 'cosmetic', confidence: cosmetic, reason: says('cosmetic') };
  if (cosmetic > 0.5) {
    return {
      kind: 'semantic',
      confidence: 1 - cosmetic,
      reason: `probably ${says('cosmetic')}, but not sure enough to go past it`,
    };
  }
  return { kind: 'semantic', confidence: 1 - cosmetic, reason: says('semantic') };
}

export async function askJev(input: ClassifyInput, cfg: ModelConfig) {
  const { json } = await postJson(
    cfg,
    '/systemone',
    { authorization: `Bearer ${cfg.apiKey ?? ''}` },
    buildJevRequest(input, cfg.model),
  );
  return readJevAnswer(json);
}
