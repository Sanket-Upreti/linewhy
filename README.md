# strata

**Why is this line here?**

`git blame` names the last commit that touched a line. That is almost never the
commit that *decided* it — the surface is usually a formatter run, a rename, or
a bulk edit that rewrote the text without meaning anything by it. The real
decision sits further down.

`strata` descends through those layers and stops at the commit that actually
made the line mean what it means.

```console
$ node src/cli.ts why src/auth/session.js:3

  src/auth/session.js:3

     3 │     refreshWindowMs: 90_000,

     HEAD  ○  7611a7d  chore: run prettier across src/
            ╎ peeled · traced lines already existed, ignoring whitespace (100%)
  BEDROCK  ●  c09da42  fix: widen refresh window to 90s for clock-skewed clients
            Fixture Author · 2026-08-15 · 1 file
            semantic · conventional-commit type implies a behaviour change (100%)
            c09da4251c0ea1a6906b3af1032985e9490b4a85

  peeled 1 layer to reach bedrock
```

v0.1 is deliberately **model-free**. Everything here is git plumbing plus
heuristics, so the layer a model eventually sits on is already trustworthy.

---

## Contents

- [Requirements](#requirements)
- [Setup](#setup)
- [Quick start](#quick-start)
- [Usage](#usage)
- [Reading the output](#reading-the-output)
- [How it works](#how-it-works)
- [The classifier](#the-classifier)
- [Project layout](#project-layout)
- [Extending it](#extending-it)
- [Troubleshooting](#troubleshooting)
- [Known limits](#known-limits)
- [Roadmap](#roadmap)

---

## Requirements

| | |
| --- | --- |
| Node | 26.7.0, pinned in `mise.toml` |
| git | 2.30+ (needs `log -L`, `-M` rename detection) |
| Dependencies | **none at runtime** |

Node 26 executes TypeScript directly by stripping types at load, so there is no
build step, no bundler, and nothing to install before running the tool. The only
`devDependencies` are `typescript` and `@types/node`, used solely by
`npm run typecheck`.

That constraint is why `tsconfig.json` sets `erasableSyntaxOnly: true` — it makes
the compiler reject anything the stripper cannot erase in place (enums,
namespaces, parameter properties, decorators). If `tsc` passes, Node can run it.

## Setup

```sh
cd strata
mise install        # installs node 26.7.0 from mise.toml
node src/cli.ts --help
```

If `node -v` still shows an older version, mise is not activated in your shell.
Either activate it, or run through mise directly:

```sh
mise exec -- node src/cli.ts --help
```

Optional, for typechecking only:

```sh
npm install
npm run typecheck
```

## Quick start

The fastest way to see a descent that actually peels something is the fixture —
a throwaway repo whose history has known strata:

```sh
./test/make-fixture.sh /tmp/strata-fixture
node src/cli.ts why src/auth/session.js:3 -C /tmp/strata-fixture
```

The fixture builds five commits in this order (oldest first):

1. `Add session config` — introduces `refreshWindowMs: 30_000`
2. `fix: widen refresh window to 90s for clock-skewed clients` ← **the answer**
3. `Merge branch 'side' into main`
4. `refactor: move session config under src/auth` (a `git mv`)
5. `chore: run prettier across src/` (reindents everything)

`git blame` on line 3 returns commit 5. `strata` should return commit 2.

Then point it at your own code:

```sh
node src/cli.ts why src/lib/whatever.ts:42 -C ~/path/to/repo
```

## Usage

```
usage
  strata why <file>:<line>
  strata why <file>:<start>-<end>

options
  -C, --repo <path>   repository to inspect (default: current directory)
  -d, --depth <n>     maximum layers to peel (default: 12)
      --json          emit the descent as JSON
  -h, --help          show usage
  -v, --version       print version
```

The path is resolved the way you typed it — relative to your current directory,
or to `--repo` if you passed one — and must be tracked by git. Untracked files
have no history to descend.

**Examples**

```sh
# a single line, in the repo you are standing in
node src/cli.ts why src/lib/auth.ts:142

# a range, in another repo, digging deeper than the default
node src/cli.ts why src/app/page.tsx:40-52 -C ~/code/app --depth 25

# machine-readable, for scripting or for inspecting the signals
node src/cli.ts why src/lib/auth.ts:142 --json | jq '.layers[].verdict'
```

**Exit codes**

| Code | Meaning |
| --- | --- |
| `0` | descent completed |
| `1` | git failed — not a repo, bad revision, unreadable path |
| `2` | usage error — bad target, unknown flag, line past end of file |

**Environment**

`NO_COLOR` (or a non-TTY stdout, or `TERM=dumb`) disables ANSI colour. Piping to
a file or another program is safe.

## Reading the output

```
  src/auth/session.js:3          ← the target you asked about

     3 │     refreshWindowMs: 90_000,     ← the line as it reads at HEAD

     HEAD  ○  7611a7d  chore: run prettier across src/
            ╎ peeled · traced lines already existed, ignoring whitespace (100%)
       ↑    ↑     ↑            ↑                      ↑                      ↑
       │    │     │            │                      │            confidence
       │    │     │            │              strongest signal that decided it
       │    │     │        commit subject
       │    │   short sha
       │  hollow marker = peeled
     depth below HEAD

  BEDROCK  ●  c09da42  fix: widen refresh window to 90s for clock-skewed clients
            Fixture Author · 2026-08-15 · 1 file      ← who, when, how wide
            semantic · conventional-commit type implies … (100%)
            c09da4251c0ea1a6906b3af1032985e9490b4a85   ← full sha, for copying

  peeled 1 layer to reach bedrock                      ← why the descent stopped
```

The last line reports one of three outcomes:

| Line | Meaning |
| --- | --- |
| `peeled N layers to reach bedrock` | found a semantic commit — the normal result |
| `the surface commit is bedrock — nothing to peel` | blame was right this time |
| `history ends here — these lines were introduced by the oldest commit shown` | everything looked cosmetic, but there is nothing older; the oldest commit is bedrock by definition |
| `hit the depth cap after N layers` | cosmetic all the way down; retry with `--depth` |

When the descent stops on `history ends here`, the bedrock verdict reads
`cosmetic, but nothing older exists` rather than `semantic` — the label is
honest about *why* that commit is bedrock.

## How it works

The pipeline is four steps, and only step 3 involves any judgement.

### 1. Resolve the target

`git ls-files --full-name --error-unmatch` turns whatever path you typed into a
repo-root-relative path and proves git tracks it. Then the line number is checked
against the file's length at HEAD, so `:9999` fails with a usage error rather
than an empty result.

### 2. Get the line's history

```sh
git log -L <start>,<end>:<file> --max-count=<depth+1> --format=…
```

`git log -L` is the engine of the whole tool. It walks backwards through history
tracking a *range of lines* rather than a file, remapping the range as lines
shift above it, and following content through moves. It terminates naturally at
the commit that introduced the lines.

**What git already filters for you.** Merges and pure renames never reach the
classifier, because `git log -L` omits any commit that did not change the
content of the traced range. In the fixture above, commits 3 and 4 simply never
appear. That is a load-bearing discovery: the classifier's job is narrower than
it first looks. It only has to recognise noise that *does* touch content —
formatter runs, comment churn, bulk refactors, bots.

**The lopsided-hunk gotcha.** `git log -L` scopes the *post*-image to your traced
range but emits a *wider pre*-image. Ask about one line and a reindent arrives
looking like this:

```diff
@@ -2,3 +3,1 @@
+    refreshWindowMs: 90_000,
-  cookieName: "sid",
-  refreshWindowMs: 90_000,
-  sameSite: "lax",
```

One line added, three removed — for a change that altered nothing. Comparing the
added and removed blocks wholesale therefore misreads every reformat as a
rewrite. The question that survives the asymmetry is narrower:

> Did any line appear that was not already there in some form?

That is `novelLines()` in `src/classify.ts`. It squashes whitespace out of every
line to get a comparison key, then returns only the added lines whose key was not
already present among the removed ones. Worth remembering when you write the
v0.2 prompt — the model needs the same framing, or it will make the same mistake.

### 3. Classify each commit

Cosmetic or semantic. See [The classifier](#the-classifier).

### 4. Descend

Walk the commits newest-first, peeling cosmetic ones, and stop at the first
semantic commit. That is bedrock. Stop conditions:

- **`bedrock`** — a semantic commit was found.
- **`history-exhausted`** — the list ran out while everything still looked
  cosmetic. The oldest commit introduced the lines, so it is bedrock regardless.
- **`depth-cap`** — `--depth` was reached first.

This is a straight loop on purpose. It becomes a scored frontier search in v0.4,
and it is much easier to trust the git layer before anything clever sits on top.

## The classifier

`src/classify.ts` scores independent signals, each voting cosmetic or semantic
with a weight in 0..1.

| Signal | Votes | Weight | Fires when |
| --- | --- | --- | --- |
| `no-new-content` | cosmetic | 0.90 | every traced line already existed, ignoring whitespace |
| `merge` | cosmetic | 0.90 | more than one parent |
| `bot-author` | cosmetic | 0.80 | author matches dependabot / renovate / `[bot]` |
| `formatter-subject` | cosmetic | 0.75 | subject mentions prettier, eslint, reformat, typo, rename … |
| `mostly-renames` | cosmetic | 0.70 | over half the changed paths were renames |
| `housekeeping-type` | cosmetic | 0.65 | subject starts `chore:` `style:` `ci:` `build:` `docs:` `test:` `revert:` |
| `comment-only` | cosmetic | 0.60 | every new line in the range is a comment |
| `bulk-change` | cosmetic | 0.50 | 25+ files changed (`BULK_FILE_COUNT`) |
| `substantive-type` | semantic | 0.65 | subject starts `fix:` `feat:` `perf:` |
| `code-changed` | semantic | 0.60 | genuinely new non-comment code in the range |
| `lines-removed` | semantic | 0.55 | the traced lines were deleted here |
| `root-commit` | semantic | 0.50 | no parents — history ends |

### How the votes combine

Each side is aggregated with a **noisy-OR**:

```
score = 1 - Π (1 - weight)
```

so three weak signals cannot outrank one strong one, and no score runs past 1.
The winning side decides the verdict, and confidence is reported as that side's
*share* of the total evidence:

```
confidence = max(cosmetic, semantic) / (cosmetic + semantic)
```

Two evenly matched sides therefore read as ~50% rather than as high confidence
for whichever edged ahead. A commit with a `chore:` prefix that also contains
real code changes will show up around 60% — which is the honest answer.

**With no signals at all, the verdict is `semantic`,** so the descent stops.
Showing a commit that might be the wrong one beats burying the real answer
deeper down.

### Tuning it

Everything is data. `BULK_FILE_COUNT` and the regexes sit at the top of
`src/classify.ts`, and weights live inline with each signal. Use `--json` to see
exactly which signals fired and how they scored:

```sh
node src/cli.ts why src/lib/auth.ts:142 --json | jq '.layers[] | {sha: .commit.short, verdict: .verdict.kind, signals: [.verdict.signals[] | .name]}'
```

If you add a signal, add it to the table above too — the table *is* the spec.

## Project layout

```
strata/
├── mise.toml              node 26.7.0
├── tsconfig.json          strict + erasableSyntaxOnly (Node must be able to run it)
├── src/
│   ├── cli.ts             argument parsing, target validation, exit codes
│   ├── git.ts             every `git` invocation and all output parsing
│   ├── classify.ts        signals, scoring — the v0.2 swap point
│   ├── descend.ts         the peel loop and its stop conditions
│   ├── render.ts          terminal output
│   └── types.ts           shared shapes, including the `Classifier` contract
└── test/
    └── make-fixture.sh    builds a repo with known strata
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

v0.1 satisfies it with heuristics. v0.2 satisfies it with a model call, and
nothing else in the pipeline knows the difference — `descend.ts` takes the
classifier as an option and `cli.ts` chooses which one to pass.

A sketch of the replacement:

```ts
// src/classify-model.ts
import { generateObject } from 'ai';
import { z } from 'zod';
import type { Classifier } from './types.ts';

const Verdict = z.object({
  kind: z.enum(['cosmetic', 'semantic']),
  confidence: z.number().min(0).max(1),
  reason: z.string().max(160),
});

export const modelClassifier: Classifier = async ({ commit, shape }) => {
  const { object } = await generateObject({
    model: /* groq / gemini / ollama */,
    schema: Verdict,
    prompt: buildPrompt(commit, shape),
  });
  return { kind: object.kind, confidence: object.confidence, signals: [
    { name: 'model', votes: object.kind, weight: object.confidence, detail: object.reason },
  ]};
};
```

Three things to get right when you do:

1. **Give it the lopsided hunk honestly.** Show the raw diff *and* say which
   lines are actually novel. Do not pre-digest it into a verdict.
2. **Keep the heuristics.** Run both and log disagreements — that set is the
   most valuable artefact you will produce, and it is your eval data.
3. **Zod validates, but does not make it right.** A model that confidently
   returns `semantic` for every commit passes the schema perfectly.

Before you swap anything, grow `test/make-fixture.sh` into a real eval set:
targets whose correct bedrock you have written down. Otherwise you will be
tuning a prompt with no way to tell whether you improved it.

## Troubleshooting

**`strata: fatal: not a git repository`** — you are outside a repo, or `--repo`
points somewhere that is not one.

**`error: pathspec '…' did not match any file(s) known to git`** — the file is
untracked or the path is wrong. `strata` deliberately does not fall back to the
filesystem; a file git does not track has no history.

**`… has N lines at HEAD, asked for M`** — line numbers are validated against
HEAD, not your working tree. If you have uncommitted edits, your editor's line
numbers may have drifted from committed reality.

**Node runs but complains about the syntax** — you are on a Node older than 24.
Check `node -v`; if mise is not active in your shell, use `mise exec -- node`.

**No commits touch this line range** — usually a blank line or a lone `}`.
`git log -L` has nothing to trace. Try a range that includes real content.

## Known limits

Real, and worth knowing before you trust an answer:

- **Weak on hand-written commit subjects.** The classifier leans on conventional
  prefixes. A repo that writes `Show only active items in the monthly summary`
  gives it nothing to work with, and it stops at the first commit it sees.
- **`refactor:` is treated as neither.** It carries no vote, which is right on
  average and wrong in exactly the cases you care about — a behaviour change
  labelled as a refactor sails through as bedrock.
- **Comment detection is regex-based** and language-agnostic, so a `#` at the
  start of a line is read as a comment even in a language where it is not.
- **No cross-file reasoning.** If a line's meaning was set by a change to a
  different file in the same commit, nothing surfaces that.
- **One commit per call, no caching.** Each layer costs two `git` invocations.
  Fine at depth 12, wasteful once v0.3 adds network calls — SQLite lands then.

## Roadmap

| | |
| --- | --- |
| **v0.1** ✅ | descent, heuristic classifier, no model |
| **v0.2** | swap `heuristicClassifier` for a model behind the same signature |
| **v0.3** | Octokit — PR and issue expansion, SQLite cache |
| **v0.4** | scored frontier replaces the straight walk in `descend.ts` |
| **v0.5** | evidence ledger, citation enforcement, secret redaction |
| **v0.6** | `strata risk <file>`, natural-language targets |
| **v1.0** | expose the same tools over MCP |
