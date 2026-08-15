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
 *   node test/eval.ts --classifier model --provider ollama --model qwen3:4b
 */

import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { heuristicClassifier } from '../src/classify.ts';
import { makeModelClassifier } from '../src/classify-model.ts';
import { descend } from '../src/descend.ts';
import { fileLineCount, repoRoot, resolveTracked } from '../src/git.ts';
import { resolveModelConfig } from '../src/model.ts';
import type { Classifier, Layer } from '../src/types.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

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
  return path.replace('$FIXTURE', fixture).replace('$HOME', homedir());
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

  const cfg = resolveModelConfig(process.env['STRATA_PROVIDER']);
  if (cfg === null) {
    throw new Error(
      `classifier '${name}' needs a provider — set an API key or STRATA_PROVIDER=ollama`,
    );
  }
  // No fallback here on purpose. In the CLI, degrading to heuristics is the
  // right behaviour; in an eval it would quietly score the wrong classifier.
  return makeModelClassifier(cfg);
}

const ICON: Record<Outcome['status'], string> = {
  pass: '✓',
  fail: '✗',
  skip: '·',
  error: '!',
};

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const read = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i === -1 ? undefined : argv[i + 1];
  };

  const fixture = read('--fixture') ?? process.env['STRATA_FIXTURE'] ?? '/tmp/strata-fixture';
  const names = (read('--classifier') ?? 'heuristic').split(',').map((s) => s.trim());
  const provider = read('--provider');
  const model = read('--model');
  if (provider !== undefined) process.env['STRATA_PROVIDER'] = provider;
  if (model !== undefined) process.env['STRATA_MODEL'] = model;

  const raw = await readFile(join(HERE, 'cases.json'), 'utf8');
  const { cases } = JSON.parse(raw) as { cases: Case[] };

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

    process.stdout.write(`\n${name}\n${'─'.repeat(72)}\n`);

    const outcomes: Outcome[] = [];
    for (const kase of cases) {
      const outcome = await runCase(kase, classify, fixture);
      outcomes.push(outcome);

      process.stdout.write(`  ${ICON[outcome.status]} ${outcome.id.padEnd(26)}`);
      if (outcome.status === 'skip') {
        process.stdout.write(`skipped — ${outcome.detail}\n`);
        continue;
      }
      if (outcome.status === 'error') {
        process.stdout.write(`error — ${outcome.detail}\n`);
        continue;
      }
      process.stdout.write(`${outcome.got}\n`);
      if (outcome.status === 'fail') {
        const want = kase.expect.subjectContains ?? kase.expect.sha ?? '?';
        process.stdout.write(`${' '.repeat(31)}expected: ${want}\n`);
      }
    }

    const scored = outcomes.filter((o) => o.status === 'pass' || o.status === 'fail');
    const passed = scored.filter((o) => o.status === 'pass').length;
    const skipped = outcomes.filter((o) => o.status === 'skip').length;
    const errored = outcomes.filter((o) => o.status === 'error').length;
    const totalMs = outcomes.reduce((sum, o) => sum + o.ms, 0);

    const bits = [`${passed}/${scored.length} correct`];
    if (skipped > 0) bits.push(`${skipped} skipped`);
    if (errored > 0) bits.push(`${errored} errored`);
    bits.push(`${totalMs}ms`);
    process.stdout.write(`${'─'.repeat(72)}\n  ${bits.join(' · ')}\n`);

    failures += scored.length - passed + errored;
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
