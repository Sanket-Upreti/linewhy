#!/usr/bin/env node

/**
 * strata — dig past the noise commits to the decision behind a line.
 *
 * v0.1 is deliberately model-free. Everything here is git plumbing plus
 * heuristics, so the layer the model eventually sits on is already trustworthy.
 */

import { heuristicClassifier } from './classify.ts';
import { DEFAULT_MAX_DEPTH, descend } from './descend.ts';
import { GitError, fileLineCount, repoRoot, resolveTracked } from './git.ts';
import { renderDescent } from './render.ts';
import type { Target } from './types.ts';

const VERSION = '0.1.0';

const USAGE = `strata ${VERSION} — why is this line here?

usage
  strata why <file>:<line>
  strata why <file>:<start>-<end>

options
  -C, --repo <path>   repository to inspect (default: current directory)
  -d, --depth <n>     maximum layers to peel (default: ${DEFAULT_MAX_DEPTH})
      --json          emit the descent as JSON
  -h, --help          show this
  -v, --version       print version

examples
  strata why src/lib/auth.ts:142
  strata why src/app/page.tsx:40-52 --depth 20
`;

type Args = {
  command: string | undefined;
  spec: string | undefined;
  repo: string;
  depth: number;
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
    json: false,
    help: false,
    version: false,
  };

  const positional: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] as string;

    if (arg === '-h' || arg === '--help') {
      args.help = true;
    } else if (arg === '-v' || arg === '--version') {
      args.version = true;
    } else if (arg === '--json') {
      args.json = true;
    } else if (arg === '-C' || arg === '--repo') {
      const value = argv[++i];
      if (value === undefined) throw new UsageError(`${arg} needs a path`);
      args.repo = value;
    } else if (arg === '-d' || arg === '--depth') {
      const value = argv[++i];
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
    throw new UsageError(`unknown command '${args.command}' — v0.1 only knows 'why'`);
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

  const target: Target = { file, start, end: Math.min(end, lineCount) };
  const result = await descend(target, {
    root,
    classify: heuristicClassifier,
    maxDepth: args.depth,
  });

  if (args.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(renderDescent(result));
  }
  return 0;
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
  } else {
    throw err;
  }
}
