#!/usr/bin/env node

/**
 * The eval harness.
 *
 * A prompt change without this is a guess. Every case in cases.json has a
 * written-down correct bedrock, so "did that help?" becomes a number rather
 * than an impression.
 *
 *   node test/eval.ts                          # heuristics only
 *   node test/eval.ts --classifier heuristic,model
 *   node test/eval.ts --classifier model --provider ollama --model qwen2.5-coder:3b
 *   node test/eval.ts --classifier model --runs 3
 *
 * Use --runs before believing any model score. Temperature 0 is not the same
 * as deterministic, and with a handful of cases one flip is worth 20%.
 */

import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { heuristicClassifier } from '../src/classify.ts';
import { makeModelClassifier } from '../src/classify-model.ts';
import { descend } from '../src/descend.ts';
import { fileLineCount, repoRoot, resolveTracked } from '../src/git.ts';
import { reportRetriesToStderr, resetRetryStats, retryStats } from '../src/model.ts';
import { resolveModelConfig } from '../src/model.ts';
import type { Classifier, Layer } from '../src/types.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Git Bash on Windows maps /tmp to the user's temp folder. Node does not. */
const DEFAULT_FIXTURE =
  process.platform === 'win32' ? join(tmpdir(), 'linewhy-fixture') : '/tmp/linewhy-fixture';

type Case = {
  id: string;
  repo: string;
  target: string;
  expect: { subjectContains?: string; sha?: string };
  why: string;
};

type Outcome = {
  id: string;
  status: 'pass' | 'fail' | 'skip' | 'error';
  got: string;
  peeled: number;
  ms: number;
  detail: string;
};

function expand(path: string, fixture: string): string {
  return path
    .replace('$FIXTURE', fixture)
    .replace('$THREAD_MARK', process.env['LINEWHY_THREAD_MARK'] ?? join(HERE, '../../thread-mark'))
    .replace('$HOME', homedir());
}

function matches(layer: Layer, expect: Case['expect']): boolean {
  if (expect.sha !== undefined) return layer.commit.sha.startsWith(expect.sha);
  if (expect.subjectContains !== undefined) {
    return layer.commit.subject.toLowerCase().includes(expect.subjectContains.toLowerCase());
  }
  return false;
}

async function runCase(kase: Case, classify: Classifier, fixture: string): Promise<Outcome> {
  const repo = expand(kase.repo, fixture);
  const base: Omit<Outcome, 'status' | 'got' | 'detail'> = { id: kase.id, peeled: 0, ms: 0 };

  if (!existsSync(repo)) {
    return { ...base, status: 'skip', got: '', detail: `no repo at ${repo}` };
  }

  const match = /^(.*):(\d+)(?:-(\d+))?$/.exec(kase.target);
  if (!match) {
    return { ...base, status: 'error', got: '', detail: `bad target '${kase.target}'` };
  }

  const started = Date.now();
  try {
    const root = await repoRoot(repo);
    const file = await resolveTracked(match[1] as string, repo);
    const start = Number(match[2]);
    const end = match[3] === undefined ? start : Number(match[3]);
    const lineCount = await fileLineCount(file, root);

    const result = await descend(
      { file, start, end: Math.min(end, lineCount) },
      { root, classify },
    );

    const ms = Date.now() - started;
    const bedrock = result.bedrock;
    if (!bedrock) {
      return { ...base, ms, status: 'fail', got: '(no bedrock)', detail: result.stoppedBecause };
    }

    const got = `${bedrock.commit.short} ${bedrock.commit.subject}`;
    return {
      id: kase.id,
      ms,
      peeled: result.layers.length - 1,
      status: matches(bedrock, kase.expect) ? 'pass' : 'fail',
      got,
      detail: result.stoppedBecause,
    };
  } catch (err) {
    return {
      ...base,
      ms: Date.now() - started,
      status: 'error',
      got: '',
      detail: (err as Error).message,
    };
  }
}

function buildClassifier(name: string): Classifier {
  if (name === 'heuristic') return heuristicClassifier;

  const cfg = resolveModelConfig(process.env['LINEWHY_PROVIDER']);
  if (cfg === null) {
    throw new Error(
      `classifier '${name}' needs a provider — set an API key or LINEWHY_PROVIDER=ollama`,
    );
  }
  // No fallback here on purpose. In the CLI, degrading to heuristics is the
  // right behaviour; in an eval it would quietly score the wrong classifier.
  return makeModelClassifier(cfg);
}

/**
 * Width of the id column, set once from the loaded cases.
 *
 * It was a hardcoded 30, which was fine until a case id was longer than that
 * and the commit ran straight into it: `thread-mark-request-field` and the SHA with no gap. The
 * continuation lines below indent to match, so they are all derived from this.
 */
let idWidth = 30;

const ICON: Record<Outcome['status'], string> = {
  pass: '✓',
  fail: '✗',
  skip: '·',
  error: '!',
};

/**
 * Progress for multi-run evals, which print nothing until the end.
 *
 * A local model takes several seconds a commit, so three runs of eight cases
 * is ten minutes of silence -- indistinguishable from a hang, which is the
 * exact failure the backoff reporting in model.ts exists to prevent. It goes to
 * stderr so `node test/eval.ts > report.txt` still captures a clean report.
 *
 * On a terminal it rewrites one line. Redirected to a file it prints a line per
 * case, since that is where you are watching with `tail -f` and \r is useless.
 */
function progress(
  run: number,
  runs: number,
  index: number,
  total: number,
  kase: Case,
  outcome?: Outcome,
): void {
  const head = `  run ${run}/${runs} · ${index}/${total} ${kase.id}`;
  if (process.stderr.isTTY === true) {
    if (outcome === undefined) process.stderr.write(`\r\x1b[2K${head} …`);
    return;
  }
  if (outcome !== undefined) process.stderr.write(`${head} ${ICON[outcome.status]}\n`);
}

function clearProgress(): void {
  if (process.stderr.isTTY === true) process.stderr.write('\r\x1b[2K');
}

function reportCase(kase: Case, outcome: Outcome): void {
  process.stdout.write(`  ${ICON[outcome.status]} ${outcome.id.padEnd(idWidth)}`);
  if (outcome.status === 'skip') {
    process.stdout.write(`skipped — ${outcome.detail}\n`);
    return;
  }
  if (outcome.status === 'error') {
    process.stdout.write(`error — ${outcome.detail}\n`);
    return;
  }
  process.stdout.write(`${outcome.got}\n`);
  if (outcome.status === 'fail') {
    const want = kase.expect.subjectContains ?? kase.expect.sha ?? '?';
    process.stdout.write(`${' '.repeat(idWidth + 5)}expected: ${want}\n`);
  }
}

/**
 * Collapse repeated runs of the same case into one line.
 *
 * A model at temperature 0 is not actually deterministic, so a case that
 * passes once tells you very little. Anything that does not land the same way
 * every time is marked flaky and must not be read as a score.
 */
function reportAcrossRuns(cases: Case[], runs: Outcome[][]): number {
  let flaky = 0;

  for (let i = 0; i < cases.length; i += 1) {
    const kase = cases[i] as Case;
    const per = runs.map((r) => r[i] as Outcome);
    const passes = per.filter((o) => o.status === 'pass').length;
    const scored = per.filter((o) => o.status === 'pass' || o.status === 'fail').length;
    const first = per[0] as Outcome;

    if (scored === 0) {
      process.stdout.write(`  ${ICON[first.status]} ${kase.id.padEnd(idWidth)}${' '.repeat(6)}${first.status === 'skip' ? `skipped — ${first.detail}` : `error — ${first.detail}`}\n`);
      continue;
    }

    const stable = passes === 0 || passes === scored;
    if (!stable) flaky += 1;
    const icon = passes === scored ? ICON.pass : passes === 0 ? ICON.fail : '~';

    process.stdout.write(`  ${icon} ${kase.id.padEnd(idWidth)}${`${passes}/${scored}`.padEnd(6)}`);
    if (stable) {
      process.stdout.write(`${first.got}\n`);
    } else {
      const seen = [...new Set(per.map((o) => o.got))];
      process.stdout.write(`FLAKY — landed on ${seen.length} different commits\n`);
      for (const got of seen) process.stdout.write(`${' '.repeat(idWidth + 11)}${got}\n`);
    }
    if (passes < scored) {
      const want = kase.expect.subjectContains ?? kase.expect.sha ?? '?';
      process.stdout.write(`${' '.repeat(idWidth + 11)}expected: ${want}\n`);
    }
  }

  return flaky;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const read = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i === -1 ? undefined : argv[i + 1];
  };

  const fixture = read('--fixture') ?? process.env['LINEWHY_FIXTURE'] ?? DEFAULT_FIXTURE;
  const runs = Math.max(1, Number(read('--runs') ?? 1));
  const names = (read('--classifier') ?? 'heuristic').split(',').map((s) => s.trim());
  const provider = read('--provider');
  const model = read('--model');
  if (provider !== undefined) process.env['LINEWHY_PROVIDER'] = provider;
  if (model !== undefined) process.env['LINEWHY_MODEL'] = model;

  reportRetriesToStderr();

  const raw = await readFile(join(HERE, 'cases.json'), 'utf8');
  const { cases } = JSON.parse(raw) as { cases: Case[] };
  idWidth = Math.max(...cases.map((c) => c.id.length)) + 2;

  if (!existsSync(fixture)) {
    process.stderr.write(
      `no fixture at ${fixture} — run ./test/make-fixture.sh ${fixture}\n\n`,
    );
  }

  let failures = 0;

  for (const name of names) {
    let classify: Classifier;
    try {
      classify = buildClassifier(name);
    } catch (err) {
      process.stderr.write(`\n${name}: ${(err as Error).message}\n`);
      failures += 1;
      continue;
    }

    process.stdout.write(`\n${name}${runs > 1 ? `  ·  ${runs} runs` : ''}\n${'─'.repeat(72)}\n`);

    // Per classifier, so comparing heuristic against model does not blame one
    // for the other's throttling.
    resetRetryStats();

    const allRuns: Outcome[][] = [];
    for (let run = 1; run <= runs; run += 1) {
      const outcomes: Outcome[] = [];
      for (const [i, kase] of cases.entries()) {
        if (runs > 1) progress(run, runs, i + 1, cases.length, kase);
        const outcome = await runCase(kase, classify, fixture);
        outcomes.push(outcome);
        if (runs === 1) reportCase(kase, outcome);
        else progress(run, runs, i + 1, cases.length, kase, outcome);
      }
      allRuns.push(outcomes);
    }
    if (runs > 1) clearProgress();

    const flaky = runs > 1 ? reportAcrossRuns(cases, allRuns) : 0;

    const scores = allRuns.map((outcomes) => ({
      passed: outcomes.filter((o) => o.status === 'pass').length,
      scored: outcomes.filter((o) => o.status === 'pass' || o.status === 'fail').length,
    }));
    const first = scores[0] as { passed: number; scored: number };
    const lo = Math.min(...scores.map((s) => s.passed));
    const hi = Math.max(...scores.map((s) => s.passed));
    const last = allRuns.at(-1) as Outcome[];
    const skipped = last.filter((o) => o.status === 'skip').length;
    const errored = last.filter((o) => o.status === 'error').length;
    const totalMs = allRuns.flat().reduce((sum, o) => sum + o.ms, 0);

    const range = lo === hi ? `${lo}` : `${lo}–${hi}`;
    const bits = [`${range}/${first.scored} correct`];
    if (runs > 1) bits.push(flaky === 0 ? `${runs} runs, stable` : `${flaky} flaky`);
    if (skipped > 0) bits.push(`${skipped} skipped`);
    if (errored > 0) bits.push(`${errored} errored`);
    bits.push(`${totalMs}ms`);
    // Separated from the wall-clock number on purpose: a slow run caused by a
    // free tier throttling is a different problem from a slow classifier.
    if (retryStats.retries > 0) {
      bits.push(`${retryStats.retries} retries, ${(retryStats.waitedMs / 1000).toFixed(1)}s throttled`);
    }
    if (retryStats.paces > 0) {
      bits.push(`${retryStats.paces} paced, ${(retryStats.pacedMs / 1000).toFixed(1)}s`);
    }
    process.stdout.write(`${'─'.repeat(72)}\n  ${bits.join(' · ')}\n`);

    // A flaky case is not a pass, however often it happened to land right.
    failures += first.scored - lo + errored;
  }

  process.stdout.write('\n');
  return failures === 0 ? 0 : 1;
}

try {
  process.loadEnvFile();
} catch {
  /* no .env here */
}

process.exitCode = await main();
