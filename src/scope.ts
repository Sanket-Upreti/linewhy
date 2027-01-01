/**
 * Find the block of code a line belongs to.
 *
 * `linewhy what` needs to show a model the enclosing function rather than a
 * diff hunk, because the complaint that prompted it -- "tell me what this
 * function receives and returns" -- is unanswerable from a one-line hunk no
 * matter how the question is phrased. The classifier's context problem again,
 * one level up.
 *
 * This is indentation-driven rather than parsed. A real parser would mean a
 * dependency per language and a grammar to keep current; indentation is a
 * convention every language in this repo's reach actually follows, and being
 * approximately right is fine when the output is prose for a human. Where it
 * cannot find a declaration it falls back to a window, and says which it did
 * so the caller can be honest about it.
 */

/** Lines that plausibly open a named, callable thing. */
const DECLARATION =
  /\b(function|class|interface|enum|type|struct|def|impl|fn)\b|=>\s*\{?\s*$|^\s*(export\s+)?(default\s+)?(async\s+)?[\w$.]+\s*\([^)]*\)\s*(:\s*[^{]+)?\{?\s*$/;

/** Closing punctuation only -- the tail of a block rather than a new statement. */
const CLOSER = /^[\s)}\];,]*$/;

export type Scope = {
  /** 1-based, inclusive. */
  start: number;
  end: number;
  /** The opening line, trimmed. A label for what was found. */
  signature: string;
  /**
   * `declaration` means an enclosing function or class was identified.
   * `window` means none was, and this is just lines either side of the target.
   */
  how: 'declaration' | 'window';
  lines: string[];
};

function indentOf(line: string): number {
  const match = /^[ \t]*/.exec(line);
  // A tab counts as one column. Only comparisons matter here, and mixing tabs
  // with spaces in the same block is rare enough not to design around.
  return match ? match[0].length : 0;
}

const isBlank = (line: string): boolean => line.trim() === '';

/**
 * @param lines  whole file, 0-indexed
 * @param target 1-based line the user asked about
 * @param maxLines cap on what comes back, so one enormous function cannot
 *   blow the prompt budget
 */
export function findScope(lines: string[], target: number, maxLines = 200): Scope {
  const index = target - 1;
  if (index < 0 || index >= lines.length) {
    throw new RangeError(`line ${target} is outside a file of ${lines.length} lines`);
  }

  const targetIndent = indentOf(lines[index] as string);

  // Walk up through progressively shallower lines. The last declaration found
  // wins, so a line inside an `if` inside a function reports the function
  // rather than the `if` -- the outer thing is what a person means when they
  // ask what this code does.
  let opener = -1;
  let depth = targetIndent;
  for (let i = index; i >= 0; i -= 1) {
    const line = lines[i] as string;
    if (isBlank(line)) continue;

    const indent = indentOf(line);
    if (i !== index && indent >= depth) continue;
    depth = indent;

    if (DECLARATION.test(line)) opener = i;
    if (indent === 0) break;
  }

  if (opener === -1) {
    // No declaration above it: a top-level constant, an import, a config
    // object. A window still gives the model neighbours to reason about.
    const start = Math.max(0, index - 20);
    const end = Math.min(lines.length - 1, index + 20);
    return {
      start: start + 1,
      end: end + 1,
      signature: (lines[index] as string).trim(),
      how: 'window',
      lines: lines.slice(start, end + 1),
    };
  }

  // The block runs until something returns to the opener's indentation. That
  // line is included when it is only closing punctuation, and excluded when it
  // starts something new.
  const openerIndent = indentOf(lines[opener] as string);
  let end = lines.length - 1;
  for (let i = Math.max(opener + 1, index + 1); i < lines.length; i += 1) {
    const line = lines[i] as string;
    if (isBlank(line)) continue;
    if (indentOf(line) > openerIndent) continue;
    end = CLOSER.test(line) ? i : i - 1;
    break;
  }

  // An over-long block is windowed around the line that was asked about, not
  // truncated from the top. Cutting from the top keeps the signature and
  // throws away the code the question is about, which is exactly backwards --
  // and the signature survives regardless, since it is carried separately and
  // the prompt states it above the excerpt.
  let start = opener;
  if (end - opener + 1 > maxLines) {
    start = Math.max(opener, Math.min(index - Math.floor(maxLines / 2), end - maxLines + 1));
    end = Math.min(end, start + maxLines - 1);
  }
  if (end < index) end = Math.min(lines.length - 1, index);
  if (start > index) start = index;

  return {
    start: start + 1,
    end: end + 1,
    signature: (lines[opener] as string).trim(),
    how: 'declaration',
    lines: lines.slice(start, end + 1),
  };
}
