# Contributing

## Run it from source

You need Node.js 22.18 or newer, because the source is TypeScript that Node runs directly.

```sh
git clone https://github.com/Sanket-Upreti/linewhy.git
cd linewhy
npm install
node src/cli.ts src/cli.ts:1
```

`npm install` also builds `dist/`, which is what an installed linewhy runs. Node does not run
TypeScript from inside `node_modules`.

On macOS and Linux, `./install.sh` puts a `linewhy` command on your PATH that runs this clone.

The project was first called strata, so older commits use that name.

## Before you send a change

```sh
npm run typecheck
npm test
npm run fixture && npm run eval    # only if you changed how commits are judged
```

The rules are expected to get 4 of the 7 fixture cases, so `npm run eval` exits with an error code
even when nothing is broken. Compare the score before and after your change. See
[how linewhy is tested](docs/eval.md).

The most useful contribution is a line in a public repository where linewhy gives the wrong commit.

## Project layout

```
linewhy/
├── mise.toml               node 26.7.0
├── tsconfig.json           strict + erasableSyntaxOnly (Node must be able to run it)
├── .env.example            provider keys
├── WORKING.md              how the internals work, and why they are shaped that way
├── docs/                   reference, eval results, demo image
├── src/
│   ├── cli.ts              arguments, target validation, classifier choice, exit codes
│   ├── config.ts           where keys come from, and whether a model was asked for
│   ├── scope.ts            finds the block a line belongs to, by indentation
│   ├── explain.ts          the `what` prompt, its parser and repair attempt
│   ├── git.ts              every `git` invocation and all output parsing
│   ├── classify.ts         heuristic signals and scoring
│   ├── classify-model.ts   the prompt, the parser, the repair attempt
│   ├── classify-shadow.ts  runs both, records disagreements
│   ├── classify-check.ts   asks a second provider for its opinion
│   ├── jev.ts              the question for Jev, and how its answer is read
│   ├── model.ts            OpenAI-compatible chat client, providers, retries
│   ├── descend.ts          the peel loop and its stop conditions
│   ├── render.ts           terminal output
│   └── types.ts            shared shapes, including the `Classifier` contract
└── test/
    ├── make-fixture.sh     builds a repo with known layers
    ├── cases.json          ground truth
    ├── parse.test.ts       parsers of git, provider and model output
    ├── scope.test.ts       block detection and explanation parsing
    ├── classify.test.ts    novelLines, signals, noisy-OR scoring
    ├── release.test.ts     git settings, file names, privacy and terminal safety
    └── eval.ts             scores classifiers against it
```

`git.ts` calls `git` through `node:child_process` directly rather than through a
wrapper library, because the whole product depends on flags most wrappers hide
(`-L`, `-S`, `-C`, `--follow`) and the output formats are the thing being
engineered.

One detail worth knowing if you touch it: the `--format` separators are written
as git's own `%x1e` / `%x1f` escapes rather than literal control bytes.
`execFile` refuses to pass a NUL through argv, and letting git expand the escapes
keeps the argument printable when you copy a failing command by hand.

## Extending it

The interface that matters is in `src/types.ts`:

```ts
export type Classifier = (input: ClassifyInput) => Promise<Verdict>;
```

Three implementations satisfy it — heuristics, a model, and shadow mode wrapping
both — and nothing else in the pipeline knows which it got. `descend.ts` takes
one as an option; `cli.ts` decides.

**Adding a provider.** Add an entry to `PROVIDERS` in `src/model.ts`. Anything
speaking OpenAI-compatible `/chat/completions` needs nothing else. For a
provider with its own wire format, `chat()` is the only function to change.

**Changing the prompt.** `SYSTEM_PROMPT` and `buildPrompt()` in
`src/classify-model.ts`. Run `node test/eval.ts --classifier heuristic,model`
before and after — a change that does not move the number is not an
improvement, it is a preference.

**Adding a heuristic signal.** `detectSignals()` in `src/classify.ts`, plus a
row in the table in `docs/reference.md`. Keep
 weights interpretable; the noisy-OR does the rest.

Two things worth holding on to as this grows:

1. **Keep the heuristics.** They are the shadow, the fallback, and the baseline.
   Deleting them once the model works would throw away all three.
2. **A schema check is not a correctness check.** A model that confidently
   returns `semantic` for everything validates perfectly and scores 1/5.
