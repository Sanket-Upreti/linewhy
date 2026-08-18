# strata

**Why is this line here — and what does it do?**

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

It runs with **no API key and no network** on heuristics alone, and with a model
when one is configured. Both answer the same question behind the same interface.

There is a second command, `strata what`, for the other half of the problem —
not which commit decided a line, but what the surrounding code actually does.

This file is how to use it. **[WORKING.md](WORKING.md)** is how it works inside
— the git subtleties, the classifier contract, the model loop, and the things
that turned out to be wrong along the way.

---

## Contents

- [Two commands](#two-commands)
- [Requirements](#requirements)
- [Setup](#setup)
- [Quick start](#quick-start)
- [Usage](#usage)
- [Reading the output](#reading-the-output)
- [How it works](#how-it-works)
- [The heuristic classifier](#the-heuristic-classifier)
- [Using a model](#using-a-model)
- [Shadow mode](#shadow-mode)
- [Testing](#testing)
- [The eval harness](#the-eval-harness)
- [Project layout](#project-layout)
- [Extending it](#extending-it)
- [Troubleshooting](#troubleshooting)
- [Known limits](#known-limits)
- [Roadmap](#roadmap)

---

## Two commands

They answer different questions about the same line, and it is worth being
clear which one you want.

```sh
strata why  src/lib/invoice.ts:83   # which decision put this line here
strata what src/lib/invoice.ts:83   # what this code receives, does, returns
```

`why` is archaeology. It walks git history and needs no key.

`what` is comprehension. It sends the **enclosing function** to a model and
gets back inputs, steps, outputs, and anything a reader would otherwise
discover the hard way:

```
  src/lib/invoice.ts:83

  function buildLine(c: LineInput, discount: number): InvoiceLine
  lines 82–100

  Builds an invoice line with its totals and description text

  RECEIVES
    · c -- LineInput containing sku, name, price, quantity, tax
    · discount -- number representing discount as a fraction

  DOES
    · Computes totals from the price, quantity and tax
    · Assembles an InvoiceLine with net, tax and gross totals

  RETURNS
    InvoiceLine with sku, unitPrice, discountPct, totals, net, …

  WORTH KNOWING
    · Multiplies the discount fraction by 100 for discountPct and the description
```

`what` **needs a provider and has no fallback**. `why` degrades to heuristics
because regexes can still take a defensible position on cosmetic-versus-
semantic; there is no regex that reads code, so `what` fails with an
explanation rather than inventing one.

### Why this is not just a better `reason` line

The `why` verdict carries a one-sentence justification, and people reasonably
ask it to explain the code. It cannot, and the reason is structural rather than
a matter of wording: the classifier is shown a diff hunk and asked a binary
question. For `invoice.ts:83` its entire input is

```
+  const totals = computeTotals(c.price, c.quantity, c.tax);
```

It has never seen the function, so *"added new computation logic for line
totals"* is close to the most it can honestly say. Sending it different context
is the only fix, and different context deserved a different command.

### Finding the enclosing block

`src/scope.ts` locates the block by indentation rather than by parsing — a real
parser would mean a grammar per language to keep current, and being
approximately right is fine when the output is prose for a human. It walks up
to the outermost enclosing declaration, so a line inside an `if` inside a
function reports the function.

When there is no enclosing function — a top-level constant, a config object —
it falls back to a window of surrounding lines and **says so**, rather than
pretending it found something:

```
  no enclosing function found — read lines 1–26
```

Blocks longer than 200 lines are windowed around the line you asked about, not
truncated from the top; the signature is reported separately either way.

## Requirements

| | |
| --- | --- |
| Node | 26.7.0, pinned in `mise.toml` |
| git | 2.30+ (needs `log -L`, `-M` rename detection) |
| Dependencies | **none at runtime** |
| API key | optional — only for the model classifier |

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

To use a model, copy `.env.example` to `.env` and fill in one key. Free tiers
that work today:

| Provider | Key | Notes |
| --- | --- | --- |
| [Groq](https://console.groq.com) | `GROQ_API_KEY` | very fast — the best default for a loop |
| [Cerebras](https://cloud.cerebras.ai) | `CEREBRAS_API_KEY` | fast |
| [Google AI Studio](https://aistudio.google.com/apikey) | `GEMINI_API_KEY` | quota is **per model**; defaults to a lite model for that reason |
| [OpenRouter](https://openrouter.ai/keys) | `OPENROUTER_API_KEY` | many models, one key |
| Ollama | none | local; `--provider ollama` |

Whichever key is present is detected automatically. Nothing needs configuring
beyond that.

## Quick start

The fastest way to see a descent that actually peels something is the fixture —
a throwaway repo whose history has known strata:

```sh
./test/make-fixture.sh /tmp/strata-fixture
node src/cli.ts why src/auth/session.js:3 -C /tmp/strata-fixture
```

For that target the fixture builds five commits (oldest first):

1. `Add session config` — introduces `refreshWindowMs: 30_000`
2. `fix: widen refresh window to 90s for clock-skewed clients` ← **the answer**
3. `Merge branch 'side' into main`
4. `refactor: move session config under src/auth` (a `git mv`)
5. `chore: run prettier across src/` (reindents everything)

`git blame` on line 3 returns commit 5. `strata` should return commit 2.

It builds seven scenarios in all, each with a written-down correct answer in
`test/cases.json`:

| Target | The noise on top | Heuristics |
| --- | --- | --- |
| `src/auth/session.js:3` | a prettier run | ✅ |
| `src/http/retry.js:3` | a variable rename, described in plain language | ❌ |
| `src/util/format.js:2` | a bot's repo-wide reformat | ✅ |
| `src/api/client.js:2` | a whitespace-only reindent | ✅ |
| `src/ui/Filter.jsx:4` | a styling class added to a feature's markup | ❌ |
| `src/tax/bracket.js:2` | *nothing* — a "chore" that changed `>` to `>=` | ❌ |
| `src/cache/ttl.js:1` | a trailing comment on the traced line | ✅ |

The `bracket.js` case is the only one whose correct answer is **stop, don't
peel**. It is there to keep the eval honest: with every other case scored on
how readily the descent digs, a classifier that just answered "cosmetic" to
everything would look like it was improving.

Two of these deliberately avoid the vocabulary the heuristics match on. The
rename case never says "rename" and the styling case never says "style:",
because a case won on a keyword measures the regex, not the judgement.

See [The eval harness](#the-eval-harness) for running all of them at once.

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
  -C, --repo <path>       repository to inspect (default: current directory)
  -d, --depth <n>         maximum layers to peel (default: 12)
      --classifier <how>  auto | heuristic | model | shadow (default: auto)
      --provider <id>     groq | cerebras | gemini | openrouter | ollama | mock
      --model <id>        model name, overriding the provider default
      --log <path>        where shadow disagreements are appended
                          (default: .strata/disagreements.jsonl)
      --no-log            keep disagreements out of the filesystem
      --json              emit the descent as JSON
  -h, --help              show usage
  -v, --version           print version
```

**Classifiers**

| | |
| --- | --- |
| `heuristic` | signals only. No network, no key. |
| `model` | a model decides. Falls back to heuristics if it cannot answer. |
| `shadow` | the model decides, heuristics run alongside, disagreements are recorded. |
| `auto` | `shadow` when a provider is configured, `heuristic` otherwise. |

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

# a local model, no key, no network beyond localhost
node src/cli.ts why src/lib/auth.ts:142 --provider ollama --model qwen2.5-coder:3b
```

**Exit codes**

| Code | Meaning |
| --- | --- |
| `0` | descent completed |
| `1` | git failed — not a repo, bad revision, unreadable path |
| `2` | usage error — bad target, unknown flag, line past end of file |
| `3` | model error — unreachable provider, exhausted retries, bad key |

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

Cosmetic or semantic. Either the [heuristics](#the-heuristic-classifier) or a
[model](#using-a-model) answers, behind one interface:

```ts
export type Classifier = (input: ClassifyInput) => Promise<Verdict>;
```

`descend()` takes a `Classifier` as an option and cannot tell which it got.

### 4. Descend

Walk the commits newest-first, peeling cosmetic ones, and stop at the first
semantic commit. That is bedrock. Stop conditions:

- **`bedrock`** — a semantic commit was found.
- **`history-exhausted`** — the list ran out while everything still looked
  cosmetic. The oldest commit introduced the lines, so it is bedrock regardless.
- **`depth-cap`** — `--depth` was reached first.

This is a straight loop on purpose. It becomes a scored frontier search in v0.4,
and it is much easier to trust the git layer before anything clever sits on top.

## The heuristic classifier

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

## Using a model

`src/classify-model.ts`. Same signature, different kind of judgement.

```sh
node src/cli.ts why src/http/retry.js:3 --classifier model
```

### The prompt

Four rules do the work, and each exists because of a specific failure:

1. **Judge only the traced range.** A commit can be semantic elsewhere in the
   tree and cosmetic here. Without this the model classifies the commit rather
   than the line.
2. **The diff is lopsided.** `git log -L` scopes the added side to the range but
   shows a wider removed side, so lines look deleted when they were only pushed
   out of the window. The prompt says so explicitly, includes a precomputed
   `NOVEL LINES` section, and tells the model to trust it over its own reading.
   Without this every reindent reads as a rewrite.
3. **The subject is a hint, not evidence.** Authors mislabel. A commit titled
   `refactor` that changes a number changed behaviour.
4. **When unsure, answer semantic with low confidence.** This matches the
   heuristics' default and it is the safer error: stopping on a commit that
   might be wrong beats digging straight past the right one.

Two worked examples follow the rules — a reindent that is cosmetic, and a
`refactor:` that is semantic. The second exists specifically to teach the model
to override a misleading prefix, which is the heuristics' blind spot.

The user message is the commit metadata, the raw diff (capped at
`MAX_DIFF_LINES`), and the novel lines. Nothing is pre-digested into a verdict.

### Why raw `fetch` and not an SDK

Every provider above speaks the OpenAI-compatible `/chat/completions` shape, so
one 200-line client covers all of them and runtime dependencies stay at zero.
More to the point, the things worth learning here — what the request actually
looks like, how a small model breaks its output contract, what a 429 does to a
loop — are exactly what an SDK hides.

### Output is validated, not trusted

`response_format: json_object` is a request, not a promise. Small models still
wrap output in prose or fences, and Ollama ignores the field. So `parseVerdict`
strips fences, extracts the outermost object, parses it, and checks every field.

When that fails the model gets **one repair attempt**: its own broken output
plus what was wrong with it, and an instruction to reply with JSON only. A bare
retry would just roll the dice again. The error strings in `parseVerdict` are
written to be read by a model, because that is where they end up.

If the repair also fails, heuristics stand in and the run is marked
`model-fallback`. A rate limit degrades the answer; it does not end the run.

### Rate limits

Free tiers say no precisely, so `src/model.ts` honours `Retry-After` when
present and backs off exponentially when it is not. Retries apply to 429 and
5xx only; a 401 fails immediately, because retrying a bad key is just spending
time to be told the same thing.

Waiting is reported rather than hidden, because on a free tier most of a slow
run is sleep, and a throttled run and a hung one otherwise look identical from
outside. Each backoff prints one line to **stderr** — never stdout, so `--json`
stays clean:

```
strata: Groq rate-limited — waiting 60.0s, then attempt 2/3
```

and the totals land in the footer, kept separate from the wall clock so a slow
classifier is distinguishable from a slow provider:

```
classifier: model (Groq · openai/gpt-oss-120b) · 8 calls · 4210ms · 6 retries (12.0s waiting)
```

The eval footer reports the same as `6 retries, 12.0s throttled`, reset per
classifier so comparing heuristics against a model does not blame one for the
other's throttling.

### Pacing, and the two limits that are not the same

Providers meter on more than one axis, and they need opposite responses.

**Per-minute** limits refill continuously. Groq's free tier allows 12,000
tokens per minute and one classification costs somewhere over a thousand, so a
descent firing as fast as it walks empties the bucket in seconds and then pays
a full minute for it. Every response says how much is left and when it refills:

```
x-ratelimit-limit-tokens:      12000
x-ratelimit-remaining-tokens:  11963
x-ratelimit-reset-tokens:      185ms
```

`chat()` reads those and pauses *before* a call that would not fit, using the
last call's actual `usage.total_tokens` to predict the next one. A two-second
pause replaces a sixty-second penalty. The headers are an OpenAI convention, so
this works on any provider that sends them and does nothing on those that do
not.

```
strata: Groq token budget low (412 left, next call ~840) — pausing 2.3s for refill
… 8 calls · 4210ms · 3 paced (6.9s)
```

Not every provider publishes a budget. Google's OpenAI-compatible endpoint
sends neither `Retry-After` nor any `x-ratelimit-*` header, so there is nothing
to read and nothing to pace against. For those, the first 429 that arrives with
no metadata attached teaches a **12-second minimum gap** between requests, and
later calls hold to it rather than rediscovering the limit each time.

**Per-day** limits do not refill, and no header reports them. Groq caps the
free tier at 100,000 tokens per day and reports exhaustion as an ordinary 429
with a short `Retry-After`, so it looks exactly like the recoverable kind:

```
Rate limit reached … on tokens per day (TPD): Limit 100000, Used 99321
Please try again in 1m48s
```

Waiting that out does not help — the next request is refused the same way. Only
the response body distinguishes the two, so `chat()` reads it, treats a daily
limit as **non-retriable**, and says so:

```
Groq daily quota exhausted — not retrying.
```

The CLI then falls back to heuristics and finishes in milliseconds rather than
sleeping through several attempts first. Daily quotas reset at 00:00 UTC.

## Shadow mode

```sh
node src/cli.ts why src/http/retry.js:3 --classifier shadow
```

Runs both classifiers, answers with the model, and appends every disagreement
to `.strata/disagreements.jsonl`. Disagreements also show inline — the shape of
it, with a model's wording standing in for whatever yours actually says:

```
       -1  ○  bc3e957  Give the base delay a clearer name
            ╎ peeled · a variable was renamed; the expression is unchanged (92%)
            ⚠ heuristics said semantic (100%) · 1 new line of code in the traced range
```

**This log is the point of v0.2.** The two classifiers agree on easy commits and
part company exactly where judgement is doing work, so the log collects the hard
cases for you while you use the tool normally. Promote them into
`test/cases.json` as you confirm the right answer.

They run sequentially, not in parallel: the heuristics are free and local while
the model is rate-limited, so racing them would spend quota to save nothing.

## Testing

Two layers, and they answer different questions.

```sh
npm test          # is the code right?      offline, ~0.2s
npm run eval      # is the judgement good?  offline on heuristics
```

`npm test` is `node --test` — no framework, no dependencies. It covers the
parsers and the scoring, which is where the bugs have actually been: the
lopsided-hunk handling in `novelLines()`, the `185ms`-is-not-185-minutes trap in
`parseResetDuration()`, the fences and prose that `parseVerdict()` has to
survive, and `isDailyLimit()`, which shipped matching Groq's `tokens per day`
while silently missing Google's `PerDayPerProjectPerModel`. Each case is a bug
that happened or a shape seen in the wild, not coverage for its own sake.

It runs offline in a fifth of a second, so run it on every change.

A passing eval is not a passing build. For most of a day `--provider gemini`
was returning 404 on every call and quietly degrading to heuristics, while the
eval reported a perfectly healthy 4/8 — because nothing exercised that path and
the score it prints is a measure of judgement, not of plumbing.

## The eval harness

```sh
./test/make-fixture.sh /tmp/strata-fixture
node test/eval.ts                                   # heuristics only
node test/eval.ts --classifier heuristic,model      # compare
node test/eval.ts --classifier model --provider ollama --model qwen2.5-coder:3b
node test/eval.ts --classifier model --runs 3       # repeat, and flag flakes
```

```
heuristic  ·  2 runs
────────────────────────────────────────────────────────────────────────
  ✓ prettier-over-fix             2/2   43a6fb8 fix: widen refresh window …
  ✗ rename-over-fix               0/2   9b7d5bf Give the base delay a clearer name
                                         expected: back off exponentially
  ✓ bot-sweep-over-fix            2/2   492feac fix: pad single-digit minutes …
  ✓ reindent-over-fix             2/2   e063e84 Bump the request timeout to 15s …
  ✗ styling-class-over-feature    0/2   96d8e0e Use the same cursor on all …
                                         expected: Add a status filter
  ✗ chore-that-changed-behaviour  0/2   24c58c7 Add bracket lookup
                                         expected: tidy up bracket lookup
  ✓ comment-over-fix              2/2   95897cb fix: raise cache ttl to 5 minutes …
  ✗ private-repo-cursor-class       0/2   a1b2c3d Apply review fixes: consistent …
                                         expected: Add list filter
────────────────────────────────────────────────────────────────────────
  4/8 correct · 2 runs, stable · 606ms
```

**The heuristic baseline is 4/8.** Beating it is the bar for any prompt change.
Without a number here, prompt work is indistinguishable from superstition.

### Measured baselines

All at `--runs 3` on the same eight cases; wall clock is the total for three
runs. Every case landed the same way in all three runs, so there are no ranges.

**These are the eight-case numbers.** Five real-repo cases were added afterwards
(see *Cases from repositories nobody wrote for the eval*); the model classifiers
have not been re-measured against the thirteen-case set yet, and the heuristics
score 8/13 on it.

| classifier | score | wall clock | notes |
| --- | --- | --- | --- |
| heuristic | 4/8 | 0.2s | no key, no network |
| Groq · `openai/gpt-oss-120b` | **7/8** | 320s | best measured; 256s of it paced |
| Google AI Studio · `gemini-flash-lite-latest` | **7/8** | 402s | 298s of it paced |
| Ollama · `qwen2.5-coder:3b` | 6/8 | 439s | fully local, no key |

Both hosted classifiers' wall clocks are mostly **pacing, not thinking** — 80%
and 74% of the total was spent asleep waiting on a free tier's token budget. On
a paid key the same work is a couple of minutes.

The one case none of them get is `private-repo-cursor-class`, and all three now
fail it the same way: they peel the cursor sweep correctly and then go one layer
too far, through a commit that redesigned the markup. Whether a redesign that
re-emits a line is the commit that decided it is a harder question than any rule
here answers.

### The presentational boundary, and what actually fixed it

Every model classifier used to fail the same two cases: a commit that changes
content without changing *meaning*. `styling-class-over-feature` adds
`cursor-pointer` to a `className` that a feature commit created, and the
classifier stopped there.

Two early attempts to fix it with prompt prose both regressed a neighbouring
case, and the conclusion drawn — recorded here for a while — was that the
evidence had to change rather than the wording. **That was wrong**, and the way
it was wrong is worth keeping.

The assumed cause was `novelLines()`: it is a whitespace-squashed *exact*
comparison, so a one-token insertion into a `className` is reported in exactly
the same shape as a wholly new line, and rule 2 tells the model to trust it.
Feeding the model a token-level intra-line diff instead should have fixed it.

It did not. The model still answered semantic, with a coherent justification:
*"adds cursor-pointer class, changing UI interaction behavior."* It had never
misread the evidence. It disagreed about the **definition** — and not
unreasonably, since a cursor change is something a user can see.

So the fix was to define the term, which is rule 5:

> Appearance is not behaviour. A CSS class, colour, cursor, label, or wrapper
> element changes how something LOOKS; that is cosmetic here even though a user
> would notice it.

Measured before committing it, on the styling case against the `chore that
really did change behaviour` guard case, so a rule that just biased everything
toward "cosmetic" would show up immediately:

| | styling (want cosmetic) | bracket (want semantic) |
| --- | --- | --- |
| without rule 5 | 0/4 | 4/4 |
| with rule 5 | **4/4** | 4/4 |

Full set: Groq 5–6/8 → **7–8/8** (`rename-over-fix` also stopped being flaky),
Gemini 5/8 → **6/8**, Ollama `qwen2.5-coder:3b` 5/8 → **6/8**. All three gained
exactly the styling case, which is the strongest evidence the rule is teaching
the boundary rather than flattering one model's quirks — a 3B model running
locally picked it up as readily as a 120B one. The lesson is that a case failing
for two different reasons looks identical from the score, and the diagnosis is
worth testing directly before building the fix it implies.

Those three figures were measured before the worked examples were found to
duplicate two eval cases (below), so treat them as the shape of the gain rather
than the level. The table above supersedes them.

An aside worth keeping: Ollama's wall clock roughly doubled here, and it is not
the rule's token cost. `max_tokens` was measured at 300 against 1200 on the same
prompt and the model stopped on its own at ~130 characters either way. Peeling
further simply means more calls per case, on a box where one local
classification swings between 11s and 21s.

### The lopsided hunk hides a rename

`rename-over-fix` is the case rule 5 did not touch. A commit renames `baseMs` to
`baseDelayMs`; the deciding commit one layer below it changed linear backoff to
exponential. Every classifier stopped on the rename.

The evidence is why. `git log -L` scopes the added side to the traced line but
emits a wider removed side, so the entire diff the model sees is:

```diff
-export function retryDelay(attempt, baseMs = 200) {
-  const delay = baseMs * 2 ** attempt;
+  const delay = baseDelayMs * 2 ** attempt;
```

The old name's declaration appears only as a deletion, and `novelLines()` — a
whitespace-squashed *exact* comparison — reports the new line as wholly novel.
The 3B model read that exactly as written: *"introducing a new variable."* It
was not confused. It was told a variable appeared, and by that evidence one had.

Four probes separated the two failures this could be, four samples each:

| what the model was given | lands on the fix | its own stated reason |
| --- | --- | --- |
| the prompt as it stood | 0/4 | "introducing a new variable" — wrong |
| a `RENAMED IDENTIFIERS` section | 0/4 | "renamed a variable **and** changed the computation" |
| a prose rule, no new evidence | 0/4 | "the name changed, but the computation remains the same" — **right** |
| both together | **4/4** | — |

The third row is the interesting one. Given prose alone the model writes the
correct cosmetic argument and then emits `semantic` anyway — every time, at
confidence 0.9. That is not a reading failure, it is a failure to map a correct
observation onto a label. Naming the verdict fixes it, but only once the
evidence supports the claim. Each half alone is worth nothing.

So `src/rename.ts` answers one narrow question: **is there a consistent set of
name swaps that makes a novel line identical to a line that was removed?** If
there is, the line computes what it computed before, and rule 6 says so.

#### Being wrong rarely matters more than being right often

A missed rename costs one case. A *false* rename tells the model a real change
is only a new name, and the descent peels straight past the commit it was sent
to find. `parseInt` to `parseFloat` is one token apart and is a different
function; `Math.min` to `Math.max` is one token apart and is a different
decision. A swap is therefore rejected when either name is called or read off an
object, when either is a language keyword, when a line needs more than two swaps
to explain (`x = a + b` and `y = c + d` share a skeleton and nothing else), and
when the swaps across one commit contradict each other.

That list was not complete on the first try. Tracing 291 sampled lines through a
real repo's history turned up three firings, and two were the same mistake:

```
</td>   ->  </tr>          claims: td -> tr
</Link> ->  </div>         claims: Link -> div
```

A JSX closing tag is one identifier apart from a different JSX closing tag, and
swapping it is a structural change, not a rename. Tags are now excluded — by
strict adjacency to `<` or `</`, so that `attempt < maxRetries` becoming
`attempt < maxAttempts` still reads as the rename it is. The third firing was
`snapshot -> point`, which turned out to be a genuine rename in that commit. On
the eight eval cases the section fires on exactly one commit, the intended one.

Known limitation: renaming an **exported** symbol is called cosmetic here, and
to a consumer of that module it is not. strata asks what put a line in *this*
file, so the answer is defensible — but it is the one most likely to be argued
with.

### The worked examples were two of the eval cases

Rule 6 took Groq to 8/8 and Gemini to 7/8 and left `qwen2.5-coder:3b` at 0/3 on
the one case it was built for. Probing the production prompt directly gave the
same answer four times out of four:

> semantic (0.9) — The commit renamed a variable... **The subject indicates a
> refactor, but the behavior changed.**

The commit's subject is *"Give the base delay a clearer name"*. It does not
contain the word refactor. The model was not reading the input; it was reciting
the prompt's own second worked example, whose output reason ends *"the subject
says refactor but the behaviour changed"* — at the same confidence, 0.9.

Looking at why it reached for that one:

| worked example | eval case |
| --- | --- |
| `src/auth/session.js:3`, `refreshWindowMs: 90_000` | `prettier-over-fix`, **identical** |
| `src/http/retry.js`, `const delay = base * 2 ** attempt` | `rename-over-fix`, one identifier away |

Both examples were written before the fixture and the fixture was written from
the same instincts, so they converged without anyone noticing. Two of eight
cases were being scored partly on recall, and on the third case the resemblance
did not inflate a score, it **caused a wrong answer that no rule could reach** —
a small model copies the nearest example instead of applying rule 6.

All three examples now use a different file, language and domain from anything
the eval traces, and they show the removed side first, as the real input does.
On the 3B, with no other change:

| | rename (want cosmetic) | bracket (want semantic) |
| --- | --- | --- |
| colliding examples | 0/4 | 4/4 |
| decontaminated | **4/4** | 4/4 |

The rule was never the problem. The lesson is narrower than "don't overfit": a
worked example is *evidence* to a small model, not illustration, and an example
that resembles the input outranks any rule written above it.

#### The obvious follow-up did not work

Decontaminating left three examples, two cosmetic to one semantic, and the 3B
promptly went the other way — it called the *real fix* under `bot-sweep-over-fix`
cosmetic, 4/4, reasoning *"Only the padding logic changed; the traced line is
identical apart from the padding function call."* It says the logic changed and
then labels it cosmetic, in the first example's phrasing. That case had been
passing 3/3 before.

Label imbalance was the obvious culprit, so a fourth example was added to make
it two and two: `sort.Slice` becoming `sort.SliceStable`, semantic, in Go, in a
domain nothing else touches. It did not fix `bot-sweep-over-fix` — still 0/4 —
and it cost `rename-over-fix`, 4/4 back down to 0/4. `sort.Slice` to
`sort.SliceStable` is also a one-token change, so it simply became the nearest
example for the rename.

It was reverted. Every example is a magnet for whatever most resembles it, and
on a 3B that outranks the rules, so adding one to fix a case moves the failure
rather than removing it. Ollama's 6/8 is where that stops: both of its misses
are overshoots, and both are the model copying an example instead of applying
rule 6. A bigger model does not have the problem — Groq and Gemini read the
rules and both sit at 7/8.

### Always use `--runs` before believing a model score

Temperature 0 is not the same as determinism. With a handful of cases one flip
is worth 12 points, and a single run cannot tell a better prompt from a luckier
sample. `--runs N` repeats the whole set, prints `passes/runs` per case, and
marks anything that did not land the same way every time as `FLAKY`:

```
  ~ rename-over-fix               1/3   FLAKY — landed on 2 different commits
```

A flaky case is scored as a failure however often it happened to come out
right. The summary reports a range (`3–4/8`) whenever runs disagree.

Cases live in `test/cases.json`. `$FIXTURE` and `$HOME` are expanded, and a case
whose repo is missing is **skipped rather than failed**, so the fixture cases
run anywhere while the real-repo cases only run on the machine that has them.

The eval deliberately builds the model classifier **without** a heuristic
fallback. In the CLI, degrading is right; in an eval it would quietly score the
wrong classifier and report a number you cannot trust.

### Cases from repositories nobody wrote for the eval

Six of the first eight cases were fixtures built by `test/make-fixture.sh` to
fail in ways already understood, which is close to grading your own homework.
Five cases now come from **slackctx**, a Slack-thread-to-markdown tool with 19
commits of ordinary history and no idea strata exists:

| case | traced line | answer |
| --- | --- | --- |
| `slackctx-reindent-under-real-fix` | `client/converter.ts:29` | peel to `6db853c` |
| `slackctx-extract-rename` | `convert/format.ts:19` | peel to `0098984` |
| `slackctx-regex-tightened` | `client/markdown.ts:21` | **stop** at `47c10e8` |
| `slackctx-signature-under-layout-fix` | `client/dom.ts:19` | **stop** at `3e3da1b` |
| `slackctx-request-field` | `client/popup.ts:87` | **stop** at `8b2c47a` |

They were chosen by scanning every tracked line for one whose `git log -L`
history has two or more commits, then reading the diffs. **The ground truth was
written down before any classifier ran against them** — otherwise you are not
building an eval, you are recording what the tool already does.

Three of the five are stops, deliberately. The first eight cases were seven
peels to one stop, which quietly rewards any classifier that leans cosmetic; the
set is now nine to four. The heuristics score 4/5 on these new cases for exactly
that reason — they default to stopping — which is the imbalance being corrected,
not a sign the heuristics improved.

What the real repo offers that a fixture cannot is commits that are *both*
things at once. `3e3da1b` re-indented one line of `converter.ts` while adding a
real callback eight lines above it, so the same commit must be peeled at one
line and stopped at another. And its subject — *"give the editor room and keep
its direction control in reach"* — argues for cosmetic in both places.

### Testing without a key

`--provider mock` never touches the network and answers from the same evidence
the real prompt carries, so the pipeline, the parser and the harness can all be
exercised for free. `STRATA_MOCK` picks the failure to rehearse:

| Value | Rehearses |
| --- | --- |
| `normal` | plausible verdicts |
| `malformed` | prose instead of JSON — checks that the repair path repairs |
| `always-cosmetic` | never stopping — checks the depth cap holds |
| `always-semantic` | stopping instantly — checks disagreements record |

## Project layout

```
strata/
├── mise.toml               node 26.7.0
├── tsconfig.json           strict + erasableSyntaxOnly (Node must be able to run it)
├── .env.example            provider keys
├── WORKING.md              how the internals work, and why they are shaped that way
├── src/
│   ├── cli.ts              arguments, target validation, classifier choice, exit codes
│   ├── scope.ts            finds the block a line belongs to, by indentation
│   ├── explain.ts          the `what` prompt, its parser and repair attempt
│   ├── git.ts              every `git` invocation and all output parsing
│   ├── classify.ts         heuristic signals and scoring
│   ├── classify-model.ts   the prompt, the parser, the repair attempt
│   ├── classify-shadow.ts  runs both, records disagreements
│   ├── model.ts            OpenAI-compatible chat client, providers, retries
│   ├── descend.ts          the peel loop and its stop conditions
│   ├── render.ts           terminal output
│   └── types.ts            shared shapes, including the `Classifier` contract
└── test/
    ├── make-fixture.sh     builds a repo with known strata
    ├── cases.json          ground truth
    ├── parse.test.ts       parsers of git, provider and model output
    ├── scope.test.ts       block detection and explanation parsing
    ├── classify.test.ts    novelLines, signals, noisy-OR scoring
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
row in the table above. Keep weights interpretable; the noisy-OR does the rest.

Two things worth holding on to as this grows:

1. **Keep the heuristics.** They are the shadow, the fallback, and the baseline.
   Deleting them once the model works would throw away all three.
2. **A schema check is not a correctness check.** A model that confidently
   returns `semantic` for everything validates perfectly and scores 1/5.

## Troubleshooting

**`strata: fatal: not a git repository`** — you are outside a repo, or `--repo`
points somewhere that is not one.

**`error: pathspec '…' did not match any file(s) known to git`** — the file is
untracked or the path is wrong. `strata` deliberately does not fall back to the
filesystem; a file git does not track has no history.

**`… has N lines at HEAD, asked for M`** — line numbers are validated against
HEAD, not your working tree. If you have uncommitted edits, your editor's line
numbers may have drifted from committed reality.

**`ERR_UNKNOWN_FILE_EXTENSION: Unknown file extension ".ts"`** — an older Node
picked up the command. There is no build step here; running from source depends
on Node's own type stripping, which needs 24 or newer. Check with
`node --version`, and if it disagrees with `mise.toml` your shell is not using
the pinned toolchain — `mise install && eval "$(mise activate zsh)"`.

**`strata: no such directory: …`** — `--repo`/`-C` points at a path that does
not exist. Node reports a bad working directory and a missing `git` binary with
the same `ENOENT`, so this message distinguishes them; if git really is
missing, it says that instead.

**Node runs but complains about the syntax** — you are on a Node older than 24.
Check `node -v`; if mise is not active in your shell, use `mise exec -- node`.

**No commits touch this line range** — usually a blank line or a lone `}`.
`git log -L` has nothing to trace. Try a range that includes real content.

**`--classifier model needs a provider`** — no key was found. Put one in `.env`
in the directory you are running from, export it, or use `--provider ollama`.

**Every layer says "fell back to heuristics"** — the model is failing on every
commit and the footer is telling you so rather than hiding it. Run one target
with `--classifier model` to see the underlying error, which is usually a bad
key, a model id the provider does not recognise, or a rate limit.

**`… returned 404`** — almost always the model id. They drift; check the
provider's model list and override with `--model` or `STRATA_MODEL`.

## Known limits

Real, and worth knowing before you trust an answer:

- **The heuristics are weak on hand-written commit subjects.** They lean on
  conventional prefixes, so a repo that writes `Show only active items in the
  monthly summary` gives them nothing and they stop at the first commit they see.
  This is what the model is for, and what the 3/5 baseline measures.
- **`refactor:` carries no heuristic vote.** Right on average, wrong in exactly
  the cases you care about — a behaviour change labelled as a refactor sails
  through as bedrock.
- **Comment detection is regex-based** and language-agnostic, so a `#` at the
  start of a line is read as a comment even in a language where it is not.
- **No cross-file reasoning.** If a line's meaning was set by a change to a
  different file in the same commit, nothing surfaces that.
- **The model sees one commit at a time.** It cannot know that the next commit
  down explains this one, which is the limitation `v0.4`'s frontier addresses.
- **Nothing is cached.** Each layer costs two `git` invocations and, with a
  model, one network round trip. Fine at depth 12; SQLite lands in v0.3.
- **Commit text is untrusted input** and goes straight into the prompt. A commit
  message containing instructions is a live injection path today. Fencing and
  redaction are v0.5, and the gap is real until then.

## Roadmap

| | |
| --- | --- |
| **v0.1** ✅ | descent, heuristic classifier, no model |
| **v0.2** ✅ | model classifier, shadow mode, eval harness |
| **v0.3** | Octokit — PR and issue expansion, SQLite cache |
| **v0.4** | scored frontier replaces the straight walk in `descend.ts` |
| **v0.5** | evidence ledger, citation enforcement, secret redaction |
| **v0.6** | `strata risk <file>`, natural-language targets |
| **v1.0** | expose the same tools over MCP |
