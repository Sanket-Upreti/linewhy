/**
 * Did this commit only change what things are *called* in the traced range?
 *
 * `novelLines()` answers "did any line appear that was not already there",
 * comparing whole lines with whitespace squashed. That is a binary test, and a
 * rename fails it: `baseMs * 2 ** attempt` becomes `baseDelayMs * 2 ** attempt`
 * and the new line looks entirely new. The model then reads the lopsided hunk,
 * sees the old declaration only on the removed side, and reasonably concludes
 * that a variable was introduced.
 *
 * This narrows the question: is there a consistent set of name swaps that makes
 * a novel line *identical* to a line that was removed? If so, the line computes
 * what it computed before, and the commit is cosmetic for this range.
 *
 * The traps are why this is more than a string diff. `parseInt(s)` to
 * `parseFloat(s)` is one token apart and is a different function; `Math.min` to
 * `Math.max` is one token apart and is a different decision. Both would pass a
 * naive substitution test, so callees and members are excluded outright. A
 * false "this is only a rename" is much worse than a missed one, because it
 * peels straight past the deciding commit.
 */

import { novelLines } from './classify.ts';

export type Substitution = { from: string; to: string };

const IDENT = /[A-Za-z_$][A-Za-z0-9_$]*/g;

/**
 * A rename swaps a name for a name. Anything here changing means the *kind* of
 * statement changed, which is not a rename in any language we might be reading.
 */
const KEYWORD = new Set([
  'const', 'let', 'var', 'function', 'class', 'return', 'if', 'else', 'for', 'while',
  'new', 'await', 'async', 'import', 'export', 'from', 'typeof', 'instanceof', 'this',
  'true', 'false', 'null', 'undefined', 'def', 'fn', 'pub', 'struct', 'impl', 'type',
  'interface', 'enum', 'static', 'public', 'private', 'in', 'of', 'not', 'and', 'or',
]);

/**
 * Beyond this many swapped names on one line, "rename" stops being the simplest
 * explanation. `x = a + b` and `y = c + d` share a skeleton and share nothing else.
 */
const MAX_SUBS_PER_LINE = 2;

type Ident = { name: string; callee: boolean; member: boolean; tag: boolean };
type Shape = { skeleton: string; idents: Ident[] };

/** Split a line into its identifiers and the punctuation holding them together. */
function shapeOf(line: string): Shape {
  const idents: Ident[] = [];
  let skeleton = '';
  let last = 0;

  IDENT.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = IDENT.exec(line)) !== null) {
    const name = match[0];
    skeleton += `${line.slice(last, match.index)} `;
    last = match.index + name.length;

    let before = match.index - 1;
    while (before >= 0 && /\s/.test(line[before] as string)) before -= 1;
    let after = last;
    while (after < line.length && /\s/.test(line[after] as string)) after += 1;

    // Adjacency, not the whitespace-skipping lookback the others use: JSX and
    // HTML never put a space after `<`, and `attempt < maxRetries` always does.
    // Testing `line[before]` instead would read every comparison as a tag and
    // throw away renames on the right-hand side of a `<`.
    const prev = line[match.index - 1];
    const tag = prev === '<' || (prev === '/' && line[match.index - 2] === '<');

    idents.push({
      name,
      member: before >= 0 && line[before] === '.',
      callee: line[after] === '(',
      tag,
    });
  }
  skeleton += line.slice(last);

  // Whitespace is already how `novelLines` decides identity; keep the two
  // functions agreeing on what "the same line" means.
  return { skeleton: skeleton.replace(/\s+/g, ''), idents };
}

/** The swaps that turn `removed` into `added`, or null if that is not what happened. */
function pairSubstitutions(added: string, removed: string): Substitution[] | null {
  const to = shapeOf(added);
  const from = shapeOf(removed);
  if (to.skeleton !== from.skeleton || to.idents.length !== from.idents.length) return null;

  const subs: Substitution[] = [];
  for (let i = 0; i < to.idents.length; i += 1) {
    const a = from.idents[i] as Ident;
    const b = to.idents[i] as Ident;
    if (a.name === b.name) continue;
    // A different function called, a different property read, or a different
    // element rendered is a different decision however small the edit looks.
    // `</td>` to `</tr>` and `</Link>` to `</div>` are each one token apart,
    // and both turned up as false renames on a real repo's history.
    if (a.callee || b.callee || a.member || b.member || a.tag || b.tag) return null;
    if (KEYWORD.has(a.name) || KEYWORD.has(b.name)) return null;
    subs.push({ from: a.name, to: b.name });
  }

  if (subs.length === 0 || subs.length > MAX_SUBS_PER_LINE) return null;
  return subs;
}

/**
 * Every name swap that explains a novel line, or nothing at all.
 *
 * "Nothing at all" is also the answer when the swaps contradict each other —
 * one old name becoming two new ones, or two becoming one. A commit whose
 * renaming story does not hold together is not a commit to peel on the
 * strength of that story.
 */
export function identifierSubstitutions(added: string[], removed: string[]): Substitution[] {
  const forward = new Map<string, string>();
  const backward = new Map<string, string>();

  for (const line of novelLines(added, removed)) {
    if (line.trim() === '') continue;

    let best: Substitution[] | null = null;
    for (const candidate of removed) {
      const subs = pairSubstitutions(line, candidate);
      if (subs !== null && (best === null || subs.length < best.length)) best = subs;
    }
    if (best === null) continue;

    for (const sub of best) {
      if ((forward.get(sub.from) ?? sub.to) !== sub.to) return [];
      if ((backward.get(sub.to) ?? sub.from) !== sub.from) return [];
      forward.set(sub.from, sub.to);
      backward.set(sub.to, sub.from);
    }
  }

  return [...forward].map(([from, to]) => ({ from, to }));
}
