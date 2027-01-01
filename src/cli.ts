#!/usr/bin/env node

/**
 * linewhy — dig past the noise commits to the decision behind a line.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { heuristicClassifier } from './classify.ts';
import { makeCheckedClassifier } from './classify-check.ts';
import { makeModelClassifier } from './classify-model.ts';
import { DEFAULT_LOG_PATH, makeShadowClassifier } from './classify-shadow.ts';
import { configPath, loadConfig, unusedKey } from './config.ts';
import { DEFAULT_MAX_DEPTH, descend } from './descend.ts';
import { explain, MAX_SCOPE_LINES } from './explain.ts';
import { GitError, fileLineCount, readFileAtHead, repoRoot, resolveTracked } from './git.ts';
import { ModelError, reportRetriesToStderr, resolveModelConfig } from './model.ts';
import { renderDescent, renderExplanation } from './render.ts';
import { findScope } from './scope.ts';
import type { Classifier, Target } from './types.ts';

// Read rather than repeated, so a release cannot change one and not the other.
// The path is the same from src/ and from the built dist/.
const VERSION = (
  JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')) as {
    version: string;
  }
).version;

const CLASSIFIERS = ['auto', 'heuristic', 'model', 'shadow'] as const;
type ClassifierName = (typeof CLASSIFIERS)[number];

const USAGE = `linewhy ${VERSION} — why is this line here, and what does it do?

usage
  linewhy <file>:<line>         which decision put this line here
  linewhy <file>:<start>-<end>
  linewhy what <file>:<line>    what the surrounding code receives and returns

options
  -C, --repo <path>       repository to inspect (default: current directory)
  -d, --depth <n>         maximum layers to peel (default: ${DEFAULT_MAX_DEPTH})
      --classifier <how>  ${CLASSIFIERS.join(' | ')} (default: auto)
      --provider <id>     groq, cerebras, gemini, openrouter, openai, claude,
                          mistral, deepseek, xai, jev, ollama, custom, mock
      --model <id>        model name, overriding the provider default
      --check <id>        ask a second provider about each commit, and show
                          where it disagrees; 'jev' is made for this
      --log <path>        append shadow disagreements to this file
                          (default with --classifier shadow:
                          ${DEFAULT_LOG_PATH})
      --no-log            never write a log file
      --json              emit the descent as JSON
  -h, --help              show this
  -v, --version           print version

classifiers
  heuristic  signals only, no network, no key needed
  model      a model decides; needs a provider key
  shadow     model decides, heuristics run alongside, disagreements recorded
  auto       shadow when you have chosen a provider, heuristic otherwise

commands
  why   the default, so you can leave the word out.
        git archaeology: peels cosmetic commits to find the deciding one.

        Works with no key at all, on heuristics.
  what  code comprehension: sends the enclosing function to a model and
        reports what it receives, does and returns. Needs a provider --
        there is no heuristic that can read code.

privacy
  'why' stays on this computer until you choose a provider. A key that is only
  set in the environment does not choose one. Pass --provider or --classifier
  model, or put the key in this file to use it on every run:
  ${configPath()}

  With a provider, 'why' sends it commit subjects, authors and diffs, and
  'what' sends the enclosing function. --provider ollama sends nothing off
  this computer.

examples
  linewhy src/lib/auth.ts:142
  linewhy src/app/page.tsx:40-52 --depth 25 --classifier heuristic
  linewhy what src/lib/invoice.ts:83
  linewhy what src/lib/auth.ts:142 --provider ollama --model qwen2.5-coder:3b
`;

type Args = {
  command: string | undefined;
  spec: string | undefined;
  repo: string;
  depth: number;
  classifier: ClassifierName;
  provider: string | undefined;
  check: string | undefined;
  model: string | undefined;
  /** undefined when neither --log nor --no-log was given. */
  logPath: string | null | undefined;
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
    check: undefined,
    model: undefined,
    logPath: undefined,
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
    } else if (arg === '--check') {
      args.check = takeValue(arg, argv[++i]);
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

  // `linewhy file:line` is the whole command in the common case. The word `why`
  // is still accepted, so that it reads as a pair with `what`.
  if (positional[0] === 'why' || positional[0] === 'what') {
    args.command = positional[0];
    args.spec = positional[1];
  } else if (positional[0] !== undefined) {
    args.command = 'why';
    args.spec = positional[0];
  }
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

type Config = ReturnType<typeof loadConfig>;

export type ChosenClassifier = {
  classify: Classifier;
  label: string;
};

function chooseClassifier(args: Args, repo: string, config: Config): ChosenClassifier {
  if (args.model !== undefined) process.env['LINEWHY_MODEL'] = args.model;

  if (args.classifier === 'heuristic') {
    return { classify: heuristicClassifier, label: 'heuristic' };
  }

  const requested = config.modelRequested || args.provider !== undefined || args.model !== undefined;
  if (args.classifier === 'auto' && !requested) {
    const key = args.check === undefined ? unusedKey() : undefined;
    return {
      classify: heuristicClassifier,
      label:
        key === undefined
          ? 'heuristic'
          : `heuristic (${key.name} is set but was not used; --provider ${key.provider} uses it)`,
    };
  }

  const cfg = resolveModelConfig(args.provider, config.provider);

  if (cfg === null) {
    throw new UsageError(
      `a model needs a provider. Put a key such as OPENAI_API_KEY, ANTHROPIC_API_KEY or ` +
        `GROQ_API_KEY in ${configPath()}, or pass --provider ollama to run a model locally.`,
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
      // Only an explicit request writes into the user's repository.
      logPath:
        args.logPath !== undefined
          ? args.logPath
          : args.classifier === 'shadow'
            ? DEFAULT_LOG_PATH
            : null,
      repo,
    }),
    label: `shadow (${where})`,
  };
}

/** Wrap the chosen classifier in a second opinion, when one was asked for. */
function addCheck(chosen: ChosenClassifier, provider: string | undefined): ChosenClassifier {
  if (provider === undefined) return chosen;

  // '' because LINEWHY_MODEL and --model name a model of the first provider.
  const cfg = resolveModelConfig(provider, undefined, '');
  if (cfg === null) return chosen;
  reportRetriesToStderr();

  return {
    // No fallback: heuristics standing in for the check would be reported as
    // the opinion of a model that never answered.
    classify: makeCheckedClassifier({
      decide: chosen.classify,
      check: makeModelClassifier(cfg),
      by: cfg.provider.label,
    }),
    label: chosen.label,
  };
}

/**
 * `what` needs a model and has nothing to fall back to.
 *
 * `why` degrades to heuristics because regexes can still take a defensible
 * position on cosmetic-versus-semantic. There is no regex that describes what
 * a function receives and returns, so this fails with an explanation rather
 * than inventing one.
 */
async function runWhat(
  args: Args,
  config: Config,
  root: string,
  file: string,
  line: number,
): Promise<number> {
  if (args.model !== undefined) process.env['LINEWHY_MODEL'] = args.model;
  const cfg = resolveModelConfig(args.provider, config.provider);
  if (cfg === null) {
    throw new UsageError(
      "'what' needs a model — there is no heuristic that can read code. Set a key " +
        `in the environment or in ${configPath()}, or pass --provider ollama to run one locally.`,
    );
  }
  reportRetriesToStderr();

  const lines = await readFileAtHead(file, root);
  const scope = findScope(lines, line, MAX_SCOPE_LINES);
  const { explanation, ms, attempts } = await explain(scope, file, line, cfg);

  if (args.json) {
    process.stdout.write(`${JSON.stringify({ file, line, scope, explanation }, null, 2)}\n`);
  } else {
    process.stdout.write(
      renderExplanation(file, line, scope, explanation, {
        model: `${cfg.provider.label} · ${cfg.model}`,
        ms,
        attempts,
      }),
    );
  }
  return 0;
}

async function main(config: Config): Promise<number> {
  const args = parseArgs(process.argv.slice(2));

  // Before the missing-command check: --version is a complete request on its
  // own. Testing it after meant bare `linewhy --version` printed usage and
  // exited 2, while `linewhy --version` worked -- backwards, and the shape
  // every install script and package manager probes first.
  if (args.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (args.help || args.command === undefined) {
    process.stdout.write(USAGE);
    // Asking for help succeeded. Only a bare invocation is a usage error.
    return args.command === undefined && !args.help ? 2 : 0;
  }
  if (args.spec === undefined) {
    throw new UsageError(`'${args.command}' needs a <file>:<line> target`);
  }

  const { path, start, end } = parseSpec(args.spec);
  const root = await repoRoot(args.repo);
  const file = await resolveTracked(path, args.repo);

  const lineCount = await fileLineCount(file, root);
  if (start > lineCount) {
    throw new UsageError(`${file} has ${lineCount} lines at HEAD, asked for ${start}`);
  }

  if (args.command === 'what') return runWhat(args, config, root, file, start);

  args.check ??= process.env['LINEWHY_CHECK'] || undefined;
  const chosen = addCheck(chooseClassifier(args, root, config), args.check);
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

// Never the .env in the working directory. linewhy runs inside other people's
// repositories, and the secrets there have nothing to do with it. The file
// beside linewhy itself is for running from a clone.
const config = loadConfig([configPath(), join(import.meta.dirname, '..', '.env')]);

try {
  process.exitCode = await main(config);
} catch (err) {
  if (err instanceof UsageError) {
    process.stderr.write(`linewhy: ${err.message}\n\nRun 'linewhy --help'.\n`);
    process.exitCode = 2;
  } else if (err instanceof GitError) {
    process.stderr.write(`linewhy: ${err.message}\n`);
    process.exitCode = 1;
  } else if (err instanceof ModelError) {
    process.stderr.write(`linewhy: ${err.message}\n`);
    process.exitCode = 3;
  } else {
    throw err;
  }
}
