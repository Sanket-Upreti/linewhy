#!/usr/bin/env node

/**
 * strata — dig past the noise commits to the decision behind a line.
 */

import { join } from 'node:path';

import { heuristicClassifier } from './classify.ts';
import { makeModelClassifier } from './classify-model.ts';
import { DEFAULT_LOG_PATH, makeShadowClassifier } from './classify-shadow.ts';
import { DEFAULT_MAX_DEPTH, descend } from './descend.ts';
import { GitError, fileLineCount, repoRoot, resolveTracked } from './git.ts';
import { ModelError, PROVIDERS, reportRetriesToStderr, resolveModelConfig } from './model.ts';
import { renderDescent } from './render.ts';
import type { Classifier, Target } from './types.ts';

const VERSION = '0.2.0';

const CLASSIFIERS = ['auto', 'heuristic', 'model', 'shadow'] as const;
type ClassifierName = (typeof CLASSIFIERS)[number];

const USAGE = `strata ${VERSION} — why is this line here?

usage
  strata why <file>:<line>
  strata why <file>:<start>-<end>

options
  -C, --repo <path>       repository to inspect (default: current directory)
  -d, --depth <n>         maximum layers to peel (default: ${DEFAULT_MAX_DEPTH})
      --classifier <how>  ${CLASSIFIERS.join(' | ')} (default: auto)
      --provider <id>     ${Object.keys(PROVIDERS).join(' | ')}
      --model <id>        model name, overriding the provider default
      --log <path>        where shadow disagreements are appended
                          (default: ${DEFAULT_LOG_PATH})
      --no-log            keep disagreements out of the filesystem
      --json              emit the descent as JSON
  -h, --help              show this
  -v, --version           print version

classifiers
  heuristic  signals only, no network, no key needed
  model      a model decides; needs a provider key
  shadow     model decides, heuristics run alongside, disagreements recorded
  auto       shadow when a provider is configured, heuristic otherwise

A key is read from the environment or a .env file in the working directory.
Set GROQ_API_KEY, CEREBRAS_API_KEY, GEMINI_API_KEY or OPENROUTER_API_KEY, or
run --provider ollama for a local model.

examples
  strata why src/lib/auth.ts:142
  strata why src/app/page.tsx:40-52 --depth 25 --classifier heuristic
  strata why src/lib/auth.ts:142 --provider ollama --model qwen2.5-coder:3b
`;

type Args = {
  command: string | undefined;
  spec: string | undefined;
  repo: string;
  depth: number;
  classifier: ClassifierName;
  provider: string | undefined;
  model: string | undefined;
  logPath: string | null;
  json: boolean;
  help: boolean;
  version: boolean;
};

class UsageError extends Error {}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    command: undefined,
    spec: undefined,
    repo: process.cwd(),
    depth: DEFAULT_MAX_DEPTH,
    classifier: 'auto',
    provider: undefined,
    model: undefined,
    logPath: DEFAULT_LOG_PATH,
    json: false,
    help: false,
    version: false,
  };

  const positional: string[] = [];

  const takeValue = (flag: string, value: string | undefined): string => {
    if (value === undefined) throw new UsageError(`${flag} needs a value`);
    return value;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] as string;

    if (arg === '-h' || arg === '--help') {
      args.help = true;
    } else if (arg === '-v' || arg === '--version') {
      args.version = true;
    } else if (arg === '--json') {
      args.json = true;
    } else if (arg === '--no-log') {
      args.logPath = null;
    } else if (arg === '-C' || arg === '--repo') {
      args.repo = takeValue(arg, argv[++i]);
    } else if (arg === '--log') {
      args.logPath = takeValue(arg, argv[++i]);
    } else if (arg === '--provider') {
      args.provider = takeValue(arg, argv[++i]);
    } else if (arg === '--model') {
      args.model = takeValue(arg, argv[++i]);
    } else if (arg === '--classifier') {
      const value = takeValue(arg, argv[++i]);
      if (!(CLASSIFIERS as readonly string[]).includes(value)) {
        throw new UsageError(`--classifier must be one of: ${CLASSIFIERS.join(', ')}`);
      }
      args.classifier = value as ClassifierName;
    } else if (arg === '-d' || arg === '--depth') {
      const value = takeValue(arg, argv[++i]);
      const n = Number(value);
      if (!Number.isInteger(n) || n < 1) throw new UsageError(`${arg} needs a positive integer`);
      args.depth = n;
    } else if (arg.startsWith('-')) {
      throw new UsageError(`unknown option ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  args.command = positional[0];
  args.spec = positional[1];
  return args;
}

/** "src/a.ts:12" or "src/a.ts:12-20" — greedy so paths may contain colons. */
function parseSpec(spec: string): { path: string; start: number; end: number } {
  const match = /^(.*):(\d+)(?:-(\d+))?$/.exec(spec);
  if (!match) {
    throw new UsageError(`'${spec}' is not a <file>:<line> target`);
  }

  const path = match[1] as string;
  const start = Number(match[2]);
  const end = match[3] === undefined ? start : Number(match[3]);

  if (path === '') throw new UsageError('missing file path before the line number');
  if (start < 1) throw new UsageError('line numbers start at 1');
  if (end < start) throw new UsageError(`empty range: ${start}-${end}`);

  return { path, start, end };
}

export type ChosenClassifier = {
  classify: Classifier;
  label: string;
};

function chooseClassifier(args: Args, repo: string): ChosenClassifier {
  if (args.model !== undefined) process.env['STRATA_MODEL'] = args.model;

  if (args.classifier === 'heuristic') {
    return { classify: heuristicClassifier, label: 'heuristic' };
  }

  const cfg = resolveModelConfig(args.provider);

  if (cfg === null) {
    if (args.classifier === 'auto') {
      return { classify: heuristicClassifier, label: 'heuristic (no provider configured)' };
    }
    throw new UsageError(
      `--classifier ${args.classifier} needs a provider. Set one of ` +
        `GROQ_API_KEY, CEREBRAS_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY ` +
        `in the environment or a .env file, or pass --provider ollama.`,
    );
  }

  // Say so on stderr when a request is sleeping off a 429. Otherwise a
  // throttled descent is indistinguishable from a hung one.
  reportRetriesToStderr();

  // Heuristics stand in whenever the model cannot answer, so a rate limit
  // degrades the result instead of ending the run.
  const model = makeModelClassifier(cfg, { fallback: heuristicClassifier });
  const where = `${cfg.provider.label} · ${cfg.model}`;

  if (args.classifier === 'model') {
    return { classify: model, label: `model (${where})` };
  }

  return {
    classify: makeShadowClassifier({
      primary: model,
      shadow: heuristicClassifier,
      logPath: args.logPath,
      repo,
    }),
    label: `shadow (${where})`,
  };
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));

  if (args.help || args.command === undefined) {
    process.stdout.write(USAGE);
    return args.command === undefined && !args.help ? 2 : 0;
  }
  if (args.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (args.command !== 'why') {
    throw new UsageError(`unknown command '${args.command}' — v0.2 only knows 'why'`);
  }
  if (args.spec === undefined) {
    throw new UsageError("'why' needs a <file>:<line> target");
  }

  const { path, start, end } = parseSpec(args.spec);
  const root = await repoRoot(args.repo);
  const file = await resolveTracked(path, args.repo);

  const lineCount = await fileLineCount(file, root);
  if (start > lineCount) {
    throw new UsageError(`${file} has ${lineCount} lines at HEAD, asked for ${start}`);
  }

  const chosen = chooseClassifier(args, root);
  const target: Target = { file, start, end: Math.min(end, lineCount) };
  const result = await descend(target, {
    root,
    classify: chosen.classify,
    maxDepth: args.depth,
  });

  if (args.json) {
    process.stdout.write(`${JSON.stringify({ ...result, classifier: chosen.label }, null, 2)}\n`);
  } else {
    process.stdout.write(renderDescent(result, { classifier: chosen.label }));
  }
  return 0;
}

// Config comes from .env when present, so a key does not have to be exported
// into every shell. Absent file is the normal case, not an error.
//
// Deliberately strata's own directory, and not the working directory.
//
// Installed on PATH, this runs inside other people's repos, and those repos
// have their own .env full of their own secrets -- database URLs, app keys --
// which say nothing about strata and should not be read into this process
// just because you happened to be standing there. Reading cwd also broke the
// common case outright: a private repo ships a Next.js .env with no STRATA keys
// in it, so every run from inside that project silently lost the model and
// fell back to heuristics.
//
// Real environment variables still win, since loadEnvFile does not clobber
// what is already set. Per-invocation overrides are what the flags are for.
try {
  process.loadEnvFile(join(import.meta.dirname, '..', '.env'));
} catch {
  /* no .env alongside strata; keys may still come from the environment */
}

try {
  process.exitCode = await main();
} catch (err) {
  if (err instanceof UsageError) {
    process.stderr.write(`strata: ${err.message}\n\nRun 'strata --help'.\n`);
    process.exitCode = 2;
  } else if (err instanceof GitError) {
    process.stderr.write(`strata: ${err.message}\n`);
    process.exitCode = 1;
  } else if (err instanceof ModelError) {
    process.stderr.write(`strata: ${err.message}\n`);
    process.exitCode = 3;
  } else {
    throw err;
  }
}
