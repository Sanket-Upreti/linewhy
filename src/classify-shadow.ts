/**
 * Shadow mode: run both classifiers, answer with one, and write down every
 * case where they disagreed.
 *
 * That log is the most valuable thing v0.2 produces. Prompt changes are
 * unfalsifiable without cases to test them against, and disagreements are
 * where the cases are — the model and the heuristics agree on the easy commits
 * and part company exactly where judgement is doing work.
 */

import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Classifier, ClassifyInput, Verdict } from './types.ts';

export const DEFAULT_LOG_PATH = '.linewhy/disagreements.jsonl';

export type DisagreementRecord = {
  at: string;
  repo: string;
  target: string;
  commit: { sha: string; subject: string };
  primary: { kind: string; confidence: number; detail: string; source: string | undefined };
  shadow: { kind: string; confidence: number; detail: string; source: string | undefined };
};

export type ShadowOptions = {
  /** Whose verdict is returned. */
  primary: Classifier;
  /** Run for comparison only. */
  shadow: Classifier;
  /** Where disagreements are appended, or null to keep them in memory only. */
  logPath: string | null;
  repo: string;
  onDisagree?: (record: DisagreementRecord) => void;
};

function topDetail(verdict: Verdict): string {
  return (
    [...verdict.signals].sort((a, b) => b.weight - a.weight)[0]?.detail ?? '(no signal recorded)'
  );
}

export function makeShadowClassifier(opts: ShadowOptions): Classifier {
  return async (input: ClassifyInput): Promise<Verdict> => {
    // Sequential, not parallel: the shadow is free and local, the primary is
    // rate-limited. Racing them would waste quota when the local one is enough
    // to explain a disagreement after the fact.
    const primary = await opts.primary(input);
    const shadow = await opts.shadow(input);

    if (primary.kind === shadow.kind) return primary;

    const record: DisagreementRecord = {
      at: new Date().toISOString(),
      repo: opts.repo,
      target: `${input.target.file}:${input.target.start}-${input.target.end}`,
      commit: { sha: input.commit.sha, subject: input.commit.subject },
      primary: {
        kind: primary.kind,
        confidence: primary.confidence,
        detail: topDetail(primary),
        source: primary.source,
      },
      shadow: {
        kind: shadow.kind,
        confidence: shadow.confidence,
        detail: topDetail(shadow),
        source: shadow.source,
      },
    };

    opts.onDisagree?.(record);

    if (opts.logPath !== null) {
      try {
        await mkdir(dirname(opts.logPath), { recursive: true });
        await appendFile(opts.logPath, `${JSON.stringify(record)}\n`, 'utf8');
      } catch {
        // Losing a log line must never lose the answer the user asked for.
      }
    }

    return {
      ...primary,
      disagreedWith: {
        kind: shadow.kind,
        confidence: shadow.confidence,
        detail: topDetail(shadow),
      },
    };
  };
}
