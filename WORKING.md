# How linewhy works

`docs/reference.md` is how to use it. This is how it works inside, and why it is built
this way. Most of what follows is here because something surprised me while
building it — the surprises are the parts worth writing down.

- [The problem](#the-problem)
- [The pipeline](#the-pipeline)
- [Stage 1: the git layer](#stage-1-the-git-layer)
- [Stage 2: the classifier contract](#stage-2-the-classifier-contract)
- [Stage 3: the descent](#stage-3-the-descent)
- [Stage 4: rendering](#stage-4-rendering)
- [The model loop](#the-model-loop)
- [Shadow mode](#shadow-mode)
- [The eval, and how to not fool yourself](#the-eval-and-how-to-not-fool-yourself)
- [Things that turned out to be wrong](#things-that-turned-out-to-be-wrong)
- [Where to change things](#where-to-change-things)

---

## The problem

`git blame` answers "who last touched this line". That is almost never the
question you have. The question is "why does this line say what it says", and
the last toucher is usually a formatter, a rename, a lint sweep, or a bulk
refactor that rewrote the text without meaning anything by it.

linewhy walks *down* from the surface, discarding commits that changed how the
line looks, and stops at the first one that changed what it means. That commit
is **bedrock**.

The whole product is one judgement call — *is this commit cosmetic or
semantic?* — applied repeatedly. Everything else is plumbing that makes the
judgement possible and observable.

---

## The pipeline

```
  target: file:line
        │
        ▼
  ┌───────────────┐   git log -L      commits that actually
  │  src/git.ts   │ ────────────────► changed the traced range
  └───────────────┘                   (merges and renames already gone)
        │
        ▼
  ┌───────────────┐   for each commit, newest first
  │ src/descend.ts│ ──────────────────────────────┐
  └───────────────┘                               │
        │                                         ▼
        │                              ┌──────────────────────┐
        │                              │   Classifier         │
        │                              │  ────────────────    │
        │                              │  classify.ts      or │
        │                              │  classify-model.ts   │
        │                              │  classify-shadow.ts  │
        │                              └──────────────────────┘
        │                                         │
        │        cosmetic → keep peeling ◄────────┤
        │        semantic → this is bedrock ◄─────┘
        ▼
  ┌───────────────┐
  │ src/render.ts │  a core sample, read top to bottom
  └───────────────┘
```

Two properties matter about this shape.

**The classifier is one function type.** `(input: ClassifyInput) =>
Promise<Verdict>`, in `src/types.ts`. `descend()` takes one as an option and
cannot tell which implementation it got. That is why adding the model in v0.2
was a new module and a different argument rather than a rewrite, and why
shadow mode can wrap two classifiers into one without either knowing.

**The git layer resolves everything before judgement starts.** By the time a
classifier sees a commit, the diff is parsed, the file shape is counted, and
irrelevant commits are already gone. A classifier never shells out.

---

## Stage 1: the git layer

`src/git.ts`. Raw `git` through `node:child_process`, no wrapper library —
the tool depends on flags most wrappers hide, and the output formats are the
thing being engineered.

### `git log -L` does more of the work than expected

```
git log -L <start>,<end>:<file>
```

This traces a line range backwards through history, **remapping the range as
lines shift above it**, and stops at the commit that introduced those lines.
Getting that for free is the reason the project is feasible at all.

The surprise: **it omits most merges and all pure renames.** A commit that did
not change the *content* of the traced range does not appear. A merge can still
appear, as one does in express, which is why there is a `merge` signal. The fixture
deliberately builds both a merge and a `git mv`, and neither ever reaches the
classifier. Git does that part of the peeling before anything else runs, which
narrows the classifier's job usefully — it only has to recognise noise that
actually touches content.

### The lopsided hunk

This one cost real time. `git log -L` scopes the **post-image** to the traced
range but emits a **wider pre-image**. Ask about one line and a reindent comes
back looking like this:

```
@@ -2,3 +3,1 @@
+    refreshWindowMs: 90_000,
-  cookieName: "sid",
-  refreshWindowMs: 90_000,
-  sameSite: "lax",
```

One line added, three removed — for a change that only added indentation.
Comparing the added block against the removed block wholesale reads every
formatter run as a rewrite.

The question that survives the asymmetry is narrower:

> Did any line *appear* that was not already there in some form?

That is `novelLines()` in `src/classify.ts`. It squashes whitespace out of
each line to build a comparison key, then keeps only added lines whose key was
absent from the removed set. For the hunk above the answer is "none", and the
commit is correctly cosmetic.

This function is load-bearing for both classifiers. The heuristics score it
directly; the model prompt carries its output as a precomputed `NOVEL LINES`
section and is explicitly told to trust it over its own reading of the diff.

### Separators

`--format` fields are separated with git's own `%x1f` / `%x1e` escapes rather
than literal control bytes, because `execFile` refuses to pass a NUL through
argv. Letting git expand them keeps the argument printable when you copy a
failing command out of an error and run it by hand.

### `spawn git ENOENT` means two different things

Node raises `ENOENT` with identical text whether the `git` binary is missing or
`cwd` does not exist. The second is far more common — it is what a typo in `-C`
produces — and the message sends you off checking your git install. `git()`
now distinguishes them and says `no such directory: <path>`.

---

## Stage 2: the classifier contract

```ts
type Classifier = (input: ClassifyInput) => Promise<Verdict>;

type Verdict = {
  kind: 'cosmetic' | 'semantic';
  confidence: number;
  signals: Signal[];
  source?: 'heuristic' | 'model' | 'model-fallback';
  ms?: number;
  attempts?: number;
  disagreedWith?: { kind; confidence; detail };
};
```

`signals` is not decoration. Every verdict has to explain itself in terms the
renderer can print, because a tool whose whole output is an explanation cannot
have an inscrutable core.

### The heuristics

`src/classify.ts`. Regexes and shape counts over the commit — free, instant,
and wrong in interesting ways.

| signal | votes | weight |
| --- | --- | --- |
| `no-new-content` | cosmetic | 0.90 |
| `bot-author` | cosmetic | 0.80 |
| `formatter-subject` | cosmetic | 0.75 |
| `mostly-renames` | cosmetic | 0.70 |
| `housekeeping-type` | cosmetic | 0.65 |
| `comment-only` | cosmetic | 0.60 |
| `bulk-change` | cosmetic | 0.50 |
| `substantive-type` | semantic | 0.65 |
| `code-changed` | semantic | 0.60 |
| `lines-removed` | semantic | 0.55 |

Signals combine with a **noisy-OR** rather than a sum:

```
score = 1 - Π(1 - weight)
```

so three weak signals cannot outrank one strong one, and nothing saturates.
Confidence is reported as the winning side's share of total evidence, not its
raw score — a `chore:` commit that also carries real code lands near 60%
instead of claiming certainty in either direction.

`code-changed` is the baseline vote. It fires on nearly every genuine edit,
which is the point: cosmetic signals have to actually outweigh it.

**With no signals at all, the verdict is semantic at 0.5**, so the descent
stops. Showing a commit that might be the wrong one beats burying the real
answer under a deeper dig. That default is deliberate and it is the safe
direction to be wrong in.

### Where the heuristics necessarily fail

Nothing in a regex separates *renamed a variable* from *changed what it does*.
Both produce a line that was not there before, `code-changed` fires, and the
descent stops at full confidence. That is not a tuning problem — it is the
boundary of what pattern matching can see, and it is the entire reason there is
a model classifier.

One narrow slice of that turned out to be separable after all: `src/rename.ts`
can tell that a novel line is a removed line with names swapped. It is
deliberately **not** wired into the heuristics. It is a syntactic guess with no
notion of what a name means, and it is handed to the model as evidence, where a
reader weighs it against the subject, the diff and everything else. Given to the
heuristics it would be the only voice in the room, and a wrong guess would peel
past the answer with nothing to check it.

---

## Stage 3: the descent

`src/descend.ts`. Deliberately a plain loop:

1. `readLines()` and `lineHistory()` in parallel — the source to display and
   the candidate commits.
2. For each commit, newest first: fetch its shape, classify it.
3. `cosmetic` → record the layer, keep going. `semantic` → that layer is
   bedrock, stop.
4. If history runs out while everything was cosmetic, the **oldest layer is
   bedrock anyway** — lines have to come from somewhere.

`lineHistory` fetches `maxDepth + 1` commits so `depth-cap` can be told apart
from `history-exhausted`. That distinction is the difference between "there is
more down there, I stopped" and "this is genuinely the bottom", and the
renderer says which.

`DEFAULT_MAX_DEPTH` is 12. On a model classifier that is also a cost ceiling:
one API call per layer.

v0.4 replaces this loop with a scored frontier, at which point it becomes a
search rather than a walk. Keeping it a straight loop for now makes the git
layer easy to trust before anything clever sits on top of it.

---

## Stage 4: rendering

`src/render.ts` prints a core sample — depth labels (`HEAD`, `-1`, `BEDROCK`),
`○` for peeled and `●` for bedrock, each verdict with the signal that drove it.

Colour is off when `NO_COLOR` is set, when stdout is not a TTY, or when `TERM`
is `dumb`. `--json` prints the whole `Descent` for scripting.

The footer reports what the run cost: classifier, calls, ms, disagreements,
fallbacks, and retries.

---

## The model loop

`src/classify-model.ts` and `src/model.ts`.

### Raw fetch, not an SDK

Groq, Cerebras, Google AI Studio, OpenRouter and Ollama all speak the
OpenAI-compatible `/chat/completions` shape, so one small client covers every
free tier worth using and runtime dependencies stay at zero. The things worth
understanding here — what the request looks like, how a small model breaks its
output contract, what a 429 does to a loop — are exactly what an SDK hides.

### The prompt

Six rules, each present because of a specific failure. The first four:

1. **Judge only the traced range.** Otherwise the model classifies the commit
   rather than the line.
2. **The diff is lopsided.** Explains the asymmetry above and points at
   `NOVEL LINES` as more trustworthy than the diff.
3. **The subject is a hint, not evidence.** Authors mislabel.
4. **When unsure, answer semantic with low confidence.** Matches the
   heuristics' no-signal default and errs the same safe way.

Rule 5 says that appearance is not behaviour, and rule 6 says that a new name is
not a new computation. Both came later, and
[how linewhy is tested](docs/eval.md#the-presentational-boundary-and-what-actually-fixed-it)
records what it took to make them work.

Two worked examples follow the rules. The second is a `refactor:` that changed
a number, included specifically to teach the model to override a misleading
prefix — the blind spot it exists to cover.

### Output is validated, not trusted

`response_format: json_object` is a request, not a promise. Small models still
wrap replies in prose or fences, and Ollama ignores the field entirely.

`parseVerdict()` strips fences, extracts the outermost `{...}`, and checks
`kind`, `confidence` and `reason` individually. **Its error strings are written
to be read by a model**, because that is where they go: on a parse failure the
model gets one repair attempt carrying its own broken output and what was wrong
with it. A bare retry just rolls the dice again.

If repair also fails, the heuristics stand in and the layer is marked
`model-fallback`. A rate limit should degrade an answer, not end a run.

The eval builds the model classifier **without** that fallback, deliberately —
in the CLI degrading is right, in an eval it would quietly score the heuristics
and report a number that means nothing.

### Rate limits are the normal case

Free tiers throttle, and on a descent that means most of the wall clock can be
sleep. `chat()` honours `Retry-After` where present and backs off exponentially
where it is not; 429 and 5xx retry, 401 fails immediately, since retrying a bad
key only spends time to be told the same thing.

Backoff used to be silent, which made a throttled run and a hung one look
identical from outside — no output, just a process sitting there. It is now
observable in two places:

```
linewhy: Groq rate-limited — waiting 8.0s, then attempt 2/3
```

on stderr (never stdout, so `--json` stays clean), and a total in the footer:

```
classifier: model (Groq · openai/gpt-oss-120b) · 8 calls · 4210ms · 6 retries (12.0s waiting)
```

Adding that visibility immediately exposed a bug worth knowing about: the loop
was backing off *after* its final attempt, sleeping up to a full minute on a
`Retry-After` it would never act on before giving up anyway. Instrumentation
found it in one run.

### Two limits that need opposite responses

Reacting to a 429 after the fact is the wrong shape when the provider tells you
the budget in advance. Per-minute limits are published on every response:

```
x-ratelimit-remaining-tokens:  11963
x-ratelimit-reset-tokens:      185ms
```

`pace()` reads them and waits *before* a call that would not fit, predicting
cost from the previous call's `usage.total_tokens` — every classification
carries the same system prompt and a diff of similar size, so the last cost is
a good estimate of the next. A two-second pause replaces a sixty-second
penalty.

`parseResetDuration()` handles the compound format providers use — `2h8m9.599s`,
`185ms`, `7.66s`, or a bare number meaning seconds. The `ms` alternative has to
be tried before `m` or `185ms` parses as 185 minutes, which is the kind of bug
that only shows up as a mysterious three-hour pause.

Per-day limits are the opposite case and nearly caught me out. Groq caps the
free tier at 100,000 tokens per day, reports exhaustion as an ordinary 429 with
`Please try again in 1m48s`, and **publishes nothing about it in the
headers** — `x-ratelimit-remaining-tokens` describes the minute bucket, which
at that moment is full and completely irrelevant. Waiting out the suggested
interval just earns the same refusal. Only the response body distinguishes
them, so `chat()` matches on it and marks a daily limit non-retriable.

The cost of getting this wrong was concrete: four minutes of sleeping per
commit versus 255ms to fall back to heuristics.

It is also a good example of a diagnosis that was right, "corrected" to
something wrong, and then corrected back. The first read of a persistent
`Retry-After: 60` was "the quota is spent" — correct. Checking the headers
showed a healthy per-minute budget and produced a confident retraction. The
429's own body, which nobody had read, said `tokens per day (TPD): Limit
100000, Used 99321`. **The headers were answering a different question than
the one being asked**, and agreeing with them felt like evidence.

---

## Shadow mode

`src/classify-shadow.ts`. Runs both classifiers, answers with one, and appends
every disagreement to `.linewhy/disagreements.jsonl`.

That log is the actual product of shadow mode. The two classifiers agree on
easy commits and part company exactly where judgement is doing work, so
ordinary use collects hard cases on its own. Promote them into
`test/cases.json` as you confirm the right answer.

They run **in sequence, not in parallel**: the heuristics are free and local,
the model is rate-limited, and racing them would spend quota to save nothing.

---

## The eval, and how to not fool yourself

`test/eval.ts` scores classifiers against `test/cases.json`, over a fixture
repo built by `test/make-fixture.sh` whose history has known layers. Without
this, prompt work is indistinguishable from superstition.

Three things about it are load-bearing, and each exists because the eval
initially lied.

### A case that passes on a keyword proves nothing

The rename case originally read `Rename baseMs to baseDelayMs`. It passed —
because `FORMATTER_WORDS` contains `rename`, not because anything understood
anything. Rewording it to `Give the base delay a clearer name` restored the
failure it was written to demonstrate.

Then the exact same mistake happened again with the styling case, first written
as `style: consistent cursor classes`, which `HOUSEKEEPING_TYPE` matches. Now
`Use the same cursor on all interactive controls`.

**When a new case passes immediately, suspect the vocabulary first.**

### Every case expecting "peel" makes the set worthless

For a while all cases expected the descent to dig. That set rewards eagerness
rather than judgement: a classifier drifting toward answering `cosmetic` to
everything looks like it is improving, right until it walks past every real
answer.

`chore-that-changed-behaviour` fixes that. It changes `>` to `>=` under a
`chore:` subject, so the cosmetic-sounding prefix and the real behaviour change
point in opposite directions, and the **correct answer is to stop**.

### Temperature 0 is not determinism

A prompt change was once measured against a `4/5` observed exactly once. It
happened to hold, but that was luck, not method — with a handful of cases one
flip is worth twelve points.

```sh
node test/eval.ts --classifier model --runs 3
```

`--runs N` repeats the set, prints `passes/runs` per case, and marks anything
that did not land the same way every time:

```
  ~ rename-over-fix               1/3   FLAKY — landed on 2 different commits
```

A flaky case scores as a **failure** however often it happened to come out
right, and the summary reports a range (`3–4/8`) when runs disagree.

Never believe a model score from a single run.

---

## Things that turned out to be wrong

Kept because the corrections are more instructive than the conclusions.

**The lopsided hunk.** Described above. Comparing added against removed
wholesale was the original approach and it misread every reformat as a rewrite.

**A rule can make a prompt worse.** A fifth rule declaring presentational
changes cosmetic was written to win the cursor cases. It lost
`rename-over-fix`, three runs to three, and won neither case it targeted. The
model started calling a pure rename *"semantic · Variable name changed, may
affect usage"* — more cautious about every content edit, not just styling ones.
Folding the same idea into the existing cosmetic definition instead of adding a
competing rule scored identically. (The rule did work later, once it defined
appearance instead of listing exceptions. That is rule 5 now.)

Notably that is the **same failure `qwen2.5-coder:3b` makes unprompted**, which
suggests the boundary wants a worked example rather than more rule prose —
since rule prose is what pushed a 70B model into a 3B model's mistake.

**Small models do not always break the way you expect.** The prediction was
that a 3B model would break the JSON contract and finally exercise the repair
path. It never did — valid JSON on the first attempt, every call. It failed at
*judgement* instead, scoring exactly the same 3/5 as the regexes at roughly
300× the latency.

**A fabricated eval expectation.** An early commit cited
`app/page.tsx:120` as a known heuristic failure. That line is a closing
`</form>` tag with no meaningful origin — there was no right answer there to be
wrong about. Replaced with the verified `Table.tsx:189`.

---

## Where to change things

| You want to | Go to |
| --- | --- |
| Add or tune a heuristic signal | `detectSignals()` in `src/classify.ts` |
| Change how signals combine | `scoreSignals()` in `src/classify.ts` |
| Change what the model is told | `SYSTEM_PROMPT` in `src/classify-model.ts` |
| Change the evidence it gets | `buildPrompt()` in `src/classify-model.ts` |
| Add a provider | `PROVIDERS` in `src/model.ts` |
| Change retry or backoff behaviour | `chat()` / `backoffMs()` in `src/model.ts` |
| Turn the walk into a search | `descend()` in `src/descend.ts` |
| Add a test case | `test/make-fixture.sh` + `test/cases.json` |
| Change the output | `src/render.ts` |

Whatever you change, run the eval before and after, with `--runs 3` if a model
is involved. That is the whole discipline.
