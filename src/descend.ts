/**
 * The descent.
 *
 * Walk the commits that touched a line range, newest first, peeling off the
 * cosmetic ones until something semantic turns up. That commit is bedrock.
 *
 * v0.4 replaces the straight walk below with a scored frontier — at which
 * point this becomes a search rather than a loop. Keeping it a plain loop for
 * now makes the git layer easy to trust before anything clever sits on top.
 */

import { commitShape, lineHistory, readLines } from './git.ts';
import type { Classifier, Descent, Layer, StopReason, Target } from './types.ts';

export const DEFAULT_MAX_DEPTH = 12;

export type DescendOptions = {
  root: string;
  classify: Classifier;
  maxDepth?: number;
};

export async function descend(target: Target, opts: DescendOptions): Promise<Descent> {
  const maxDepth = opts.maxDepth ?? DEFAULT_MAX_DEPTH;

  const [source, commits] = await Promise.all([
    readLines(target, opts.root),
    // One extra so we can tell "capped" apart from "that was all the history".
    lineHistory(target, opts.root, maxDepth + 1),
  ]);

  const layers: Layer[] = [];
  let bedrock: Layer | null = null;
  let stoppedBecause: StopReason = 'history-exhausted';

  for (const [index, commit] of commits.entries()) {
    if (index >= maxDepth) {
      stoppedBecause = 'depth-cap';
      break;
    }

    const shape = await commitShape(commit, opts.root);
    const verdict = await opts.classify({ commit, shape, target });
    const layer: Layer = { depth: index, commit, shape, verdict };
    layers.push(layer);

    if (verdict.kind === 'semantic') {
      bedrock = layer;
      stoppedBecause = 'bedrock';
      break;
    }
  }

  // Cosmetic all the way down, but history ran out: the oldest commit is the
  // one that introduced these lines, so it is bedrock whatever it looks like.
  if (!bedrock && stoppedBecause === 'history-exhausted') {
    bedrock = layers.at(-1) ?? null;
  }

  return { target, source, layers, bedrock, stoppedBecause };
}
