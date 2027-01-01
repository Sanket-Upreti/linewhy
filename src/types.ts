/**
 * Shared shapes for the descent.
 *
 * The one type worth caring about long-term is `Classifier`. v0.1 satisfies it
 * with heuristics; v0.2 swaps in a model call behind the same signature and
 * nothing else in the pipeline changes.
 */

export type Target = {
  /** Path relative to the repository root. */
  file: string;
  start: number;
  end: number;
};

export type Hunk = {
  /** Path as it existed in this commit — differs from Target.file after a rename. */
  file: string;
  header: string;
  added: string[];
  removed: string[];
};

export type Commit = {
  sha: string;
  short: string;
  parents: string[];
  author: string;
  date: string;
  subject: string;
  /** Only the hunks overlapping the traced line range. */
  hunks: Hunk[];
};

export type CommitShape = {
  filesChanged: number;
  renames: number;
  isMerge: boolean;
  isRoot: boolean;
};

export type Signal = {
  name: string;
  /** Which way this signal votes. */
  votes: 'cosmetic' | 'semantic';
  /** How much it is worth, 0..1. */
  weight: number;
  detail: string;
};

export type VerdictSource =
  | 'heuristic'
  /** A model answered. */
  | 'model'
  /** The model was asked and could not deliver; heuristics stood in. */
  | 'model-fallback';

export type Verdict = {
  kind: 'cosmetic' | 'semantic';
  confidence: number;
  signals: Signal[];
  source?: VerdictSource;
  /** Wall time spent classifying, when a model was involved. */
  ms?: number;
  /** How many requests it took to get parseable output. */
  attempts?: number;
  /** Set in shadow mode when the two classifiers reached different verdicts. */
  disagreedWith?: { kind: 'cosmetic' | 'semantic'; confidence: number; detail: string };
  /** Set with --check: what the second judge said, or why it could not answer. */
  check?:
    | { by: string; kind: 'cosmetic' | 'semantic'; confidence: number; detail: string }
    | { by: string; error: string };
};

export type ClassifyInput = {
  commit: Commit;
  shape: CommitShape;
  target: Target;
};

/**
 * v0.1: heuristics. v0.2: a model call. Same signature either way.
 */
export type Classifier = (input: ClassifyInput) => Promise<Verdict>;

export type Layer = {
  depth: number;
  commit: Commit;
  shape: CommitShape;
  verdict: Verdict;
};

export type StopReason =
  /** Hit a commit that actually changed the meaning of these lines. */
  | 'bedrock'
  /** Ran out of history — the oldest layer introduced the lines. */
  | 'history-exhausted'
  /** Cosmetic all the way down until the depth cap. */
  | 'depth-cap';

export type Descent = {
  target: Target;
  /** The traced source line(s) as they read at HEAD. */
  source: string[];
  layers: Layer[];
  bedrock: Layer | null;
  stoppedBecause: StopReason;
};
