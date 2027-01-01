/**
 * Terminal output for a descent — a core sample read top to bottom.
 */

import { retryStats } from './model.ts';
import type { Explanation } from './explain.ts';
import type { Scope } from './scope.ts';
import type { Descent, Layer, Signal } from './types.ts';

const useColor =
  process.env['NO_COLOR'] === undefined &&
  process.env['TERM'] !== 'dumb' &&
  process.stdout.isTTY === true;

const paint = (code: string) => (s: string) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);

const dim = paint('2');
const bold = paint('1');
const accent = paint('36');
const brass = paint('33');

const LABEL_WIDTH = 9;

/**
 * Remove characters that act on a terminal instead of appearing in it.
 *
 * Subjects, author names and source lines come from whoever wrote the
 * repository. Printed raw, an escape sequence in a commit subject can recolour
 * or rewrite the screen, and a bidi override can reorder the text on it.
 * --json does not need this, because JSON escapes control characters itself.
 */
export function printable(text: string): string {
  return text.replace(/[\x00-\x08\x0a-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '');
}

function printableDeep<T>(value: T): T {
  if (typeof value === 'string') return printable(value) as T;
  if (Array.isArray(value)) return value.map(printableDeep) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, printableDeep(v)])) as T;
  }
  return value;
}

function label(text: string): string {
  return text.padStart(LABEL_WIDTH);
}

function strongest(signals: Signal[], votes: Signal['votes']): Signal | undefined {
  return signals
    .filter((s) => s.votes === votes)
    .sort((a, b) => b.weight - a.weight)
    .at(0);
}

function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

function depthLabel(layer: Layer, isBedrock: boolean): string {
  if (isBedrock) return 'BEDROCK';
  if (layer.depth === 0) return 'HEAD';
  return `-${layer.depth}`;
}

export type RenderMeta = {
  /** Human-readable description of which classifier ran. */
  classifier: string;
};

export function renderDescent(raw: Descent, meta?: RenderMeta): string {
  const d = printableDeep(raw);
  const out: string[] = [];
  const { target } = d;
  const range = target.start === target.end ? `${target.start}` : `${target.start}-${target.end}`;

  out.push('');
  out.push(`  ${bold(`${target.file}:${range}`)}`);
  out.push('');

  for (const [i, text] of d.source.slice(0, 5).entries()) {
    const n = String(target.start + i).padStart(6);
    out.push(`${dim(n)} ${dim('│')} ${text}`);
  }
  if (d.source.length > 5) out.push(`${dim('     …')}`);
  out.push('');

  if (d.layers.length === 0) {
    out.push(`  ${brass('No commits touch this line range.')}`);
    out.push('');
    return out.join('\n');
  }

  for (const layer of d.layers) {
    const isBedrock = d.bedrock?.commit.sha === layer.commit.sha;
    const marker = isBedrock ? accent('●') : dim('○');
    const tag = isBedrock ? accent(label('BEDROCK')) : brass(label(depthLabel(layer, false)));
    const sha = isBedrock ? bold(layer.commit.short) : dim(layer.commit.short);
    const subject = isBedrock ? layer.commit.subject : dim(layer.commit.subject);

    out.push(`${tag}  ${marker}  ${sha}  ${subject}`);

    const gutter = ' '.repeat(LABEL_WIDTH + 3);
    const reason = strongest(layer.verdict.signals, layer.verdict.kind);
    const because = reason ? ` · ${reason.detail}` : '';

    if (isBedrock) {
      // Bedrock is usually bedrock because it looked semantic. It can also be
      // bedrock only because history ran out, and saying "peeled" under a
      // BEDROCK label would be a lie about which of those happened.
      const word =
        layer.verdict.kind === 'semantic' ? 'semantic' : 'cosmetic, but nothing older exists';
      const date = layer.commit.date.slice(0, 10);
      const files = `${layer.shape.filesChanged} file${layer.shape.filesChanged === 1 ? '' : 's'}`;
      out.push(`${gutter}${dim(`${layer.commit.author} · ${date} · ${files}`)}`);
      out.push(`${gutter}${accent(word)}${dim(`${because} (${pct(layer.verdict.confidence)})`)}`);
      out.push(`${gutter}${dim(layer.commit.sha)}`);
    } else {
      out.push(
        `${gutter}${dim('╎')} ${dim(`peeled${because} (${pct(layer.verdict.confidence)})`)}`,
      );
    }

    // A disagreement is the interesting part of a shadow run, so it goes next
    // to the verdict it contradicts rather than only into the log file.
    const other = layer.verdict.disagreedWith;
    if (other) {
      out.push(
        `${gutter}${brass('⚠')} ${dim(`heuristics said ${other.kind} (${pct(other.confidence)}) · ${other.detail}`)}`,
      );
    }

    const check = layer.verdict.check;
    if (check && 'kind' in check && check.kind !== layer.verdict.kind) {
      const advice = check.kind === 'semantic' ? 'would stop here' : 'would look further back';
      out.push(
        `${gutter}${brass('⚠')} ${dim(`${check.by} disagrees and ${advice} (${pct(check.confidence)}) · ${check.detail}`)}`,
      );
    }
  }

  out.push('');

  const peeled = d.layers.length - (d.bedrock ? 1 : 0);
  const plural = peeled === 1 ? 'layer' : 'layers';
  const tail: Record<Descent['stoppedBecause'], string> = {
    bedrock:
      peeled === 0
        ? 'the surface commit is bedrock — nothing to peel'
        : `peeled ${peeled} ${plural} to reach bedrock`,
    'history-exhausted':
      'history ends here — these lines were introduced by the oldest commit shown',
    'depth-cap': `hit the depth cap after ${d.layers.length} layers · nothing semantic found, try --depth`,
  };
  out.push(`  ${dim(tail[d.stoppedBecause])}`);

  const checks = d.layers.flatMap((l) => (l.verdict.check ? [{ ...l.verdict.check, was: l.verdict.kind }] : []));
  if (checks.length > 0) {
    const by = (checks[0] as { by: string }).by;
    const failed = checks.flatMap((c) => ('error' in c ? [c.error] : []));
    const agreed = checks.filter((c) => 'kind' in c && c.kind === c.was).length;
    const commits = `${checks.length} commit${checks.length === 1 ? '' : 's'}`;
    out.push(
      `  ${dim(
        failed.length > 0
          ? `check: ${by} could not check ${failed.length} of ${commits}: ${failed[0]}`
          : `check: ${by} agrees on ${agreed} of ${commits}`,
      )}`,
    );
  }

  if (meta) {
    const timed = d.layers.filter((l) => l.verdict.ms !== undefined);
    const totalMs = timed.reduce((sum, l) => sum + (l.verdict.ms ?? 0), 0);
    const disagreements = d.layers.filter((l) => l.verdict.disagreedWith !== undefined).length;
    const fallbacks = d.layers.filter((l) => l.verdict.source === 'model-fallback').length;

    const parts = [`classifier: ${meta.classifier}`];
    if (timed.length > 0) {
      parts.push(`${timed.length} call${timed.length === 1 ? '' : 's'}`, `${totalMs}ms`);
    }
    if (disagreements > 0) parts.push(`${disagreements} disagreement${disagreements === 1 ? '' : 's'}`);
    if (fallbacks > 0) parts.push(`${fallbacks} fell back to heuristics`);
    if (retryStats.retries > 0) {
      const waited = (retryStats.waitedMs / 1000).toFixed(1);
      parts.push(`${retryStats.retries} retr${retryStats.retries === 1 ? 'y' : 'ies'} (${waited}s waiting)`);
    }
    if (retryStats.paces > 0) {
      parts.push(`${retryStats.paces} paced (${(retryStats.pacedMs / 1000).toFixed(1)}s)`);
    }
    out.push(`  ${dim(parts.join(' · '))}`);
  }

  out.push('');

  return out.join('\n');
}

/**
 * `linewhy what` output.
 *
 * Sections rather than a paragraph, because the question being answered has
 * parts -- receives, does, returns -- and a wall of prose is what the reader
 * was already looking at in the source.
 */
export function renderExplanation(
  file: string,
  target: number,
  rawScope: Scope,
  rawExplanation: Explanation,
  meta: { model: string; ms: number; attempts: number },
): string {
  const scope = printableDeep(rawScope);
  const x = printableDeep(rawExplanation);
  const out: string[] = [''];

  out.push(`  ${bold(`${file}:${target}`)}`);
  out.push('');

  if (scope.how === 'declaration') {
    out.push(`  ${accent(scope.signature)}`);
    out.push(`  ${dim(`lines ${scope.start}–${scope.end}`)}`);
  } else {
    out.push(`  ${dim(`no enclosing function found — read lines ${scope.start}–${scope.end}`)}`);
  }
  out.push('');
  out.push(`  ${x.summary}`);
  out.push('');

  const section = (label: string, items: string[]): void => {
    if (items.length === 0) return;
    out.push(`  ${brass(label)}`);
    for (const item of items) out.push(`    ${dim('·')} ${item}`);
    out.push('');
  };

  section('RECEIVES', x.receives);
  section('DOES', x.does);

  if (x.returns !== '') {
    out.push(`  ${brass('RETURNS')}`);
    out.push(`    ${x.returns}`);
    out.push('');
  }

  section('WORTH KNOWING', x.notes);

  const bits = [meta.model, `${meta.ms}ms`];
  if (meta.attempts > 1) bits.push(`${meta.attempts} attempts`);
  if (retryStats.retries > 0) {
    bits.push(`${retryStats.retries} retr${retryStats.retries === 1 ? 'y' : 'ies'}`);
  }
  if (retryStats.paces > 0) bits.push(`${retryStats.paces} paced`);
  out.push(`  ${dim(bits.join(' · '))}`);
  out.push('');

  return out.join('\n');
}
