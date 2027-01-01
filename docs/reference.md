# Reference

Every option, the output format, the rules, and what to do when something fails.
To install linewhy, see the [README](../README.md).

## Two commands

They answer different questions about the same line, and it is worth being
clear which one you want.

```sh
linewhy src/lib/invoice.ts:83        # which decision put this line here
linewhy what src/lib/invoice.ts:83   # what this code receives, does, returns
```

The first one is `why`, the default. `linewhy why <file>:<line>` does the same.

`why` is archaeology.
 It walks git history and needs no key.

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

## Usage

```
usage
  linewhy <file>:<line>
  linewhy <file>:<start>-<end>

options
  -C, --repo <path>       repository to inspect (default: current directory)
  -d, --depth <n>         maximum layers to peel (default: 12)
      --classifier <how>  auto | heuristic | model | shadow (default: auto)
      --provider <id>     groq, cerebras, gemini, openrouter, openai, claude,
                          mistral, deepseek, xai, jev, ollama, custom, mock
      --model <id>        model name, overriding the provider default
      --check <id>        ask a second provider about each commit, and show
                          where it disagrees; 'jev' is made for this
      --log <path>        append shadow disagreements to this file
                          (default with --classifier shadow:
                          .linewhy/disagreements.jsonl)
      --no-log            never write a log file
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
| `auto` | `shadow` when you have [chosen a provider](#choose-a-provider), `heuristic` otherwise. |

The path is resolved the way you typed it — relative to your current directory,
or to `--repo` if you passed one — and must be tracked by git. Untracked files
have no history to descend.

**Examples**

```sh
# a single line, in the repo you are standing in
linewhy src/lib/auth.ts:142

# a range, in another repo, digging deeper than the default
linewhy src/app/page.tsx:40-52 -C ~/code/app --depth 25

# machine-readable, for scripting or for inspecting the signals
linewhy src/lib/auth.ts:142 --json | jq '.layers[].verdict'

# a local model, no key, no network beyond localhost
linewhy src/lib/auth.ts:142 --provider ollama --model qwen2.5-coder:3b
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
linewhy src/lib/auth.ts:142 --json | jq '.layers[] | {sha: .commit.short, verdict: .verdict.kind, signals: [.verdict.signals[] | .name]}'
```

If you add a signal, add it to the table above too — the table *is* the spec.

## Choose a provider

| Provider | `--provider` | Key | Default model |
| --- | --- | --- | --- |
| [Groq](https://console.groq.com) | `groq` | `GROQ_API_KEY` | `openai/gpt-oss-120b` |
| [Cerebras](https://cloud.cerebras.ai) | `cerebras` | `CEREBRAS_API_KEY` | `gpt-oss-120b` |
| [Google AI Studio](https://aistudio.google.com/apikey) | `gemini` | `GEMINI_API_KEY` | `gemini-flash-lite-latest` |
| [OpenRouter](https://openrouter.ai/keys) | `openrouter` | `OPENROUTER_API_KEY` | `openrouter/free` |
| [OpenAI](https://platform.openai.com/api-keys) | `openai` | `OPENAI_API_KEY` | `gpt-6-luna` |
| [Claude](https://platform.claude.com) | `claude` | `ANTHROPIC_API_KEY` | `claude-opus-5-6` |
| [Mistral](https://console.mistral.ai) | `mistral` | `MISTRAL_API_KEY` | `mistral-large-latest` |
| [DeepSeek](https://platform.deepseek.com) | `deepseek` | `DEEPSEEK_API_KEY` | `deepseek-flash` |
| [xAI](https://console.x.ai) | `xai` | `XAI_API_KEY` | `grok-4.7` |
| [Jev](https://docs.typesafe.ai) | `jev` | `TYPESAFE_API_KEY` | `jev-latest` |
| [Ollama](https://ollama.com) | `ollama` | none, it runs on your computer | `qwen2.5-coder:3b` |
| Anything else | `custom` | `LINEWHY_API_KEY`, if it needs one | none, you must name one |

Use `--model` or `LINEWHY_MODEL` for a different model. The Claude default is a strong model;
`--model claude-haiku-5-5` costs much less. `openrouter/free` picks a free model for you, so two runs
can get different models. Some free models can keep what you send; read their terms first.

**Anything else** means a service or a local server with an OpenAI-compatible API, such as LM Studio,
vLLM, LiteLLM or a company gateway:

```sh
LINEWHY_BASE_URL=http://localhost:1234/v1
LINEWHY_MODEL=my-model
# LINEWHY_API_KEY=your-key
```

The requests follow the documentation of each provider and are tested against a local server. Only
Groq, Google AI Studio and Ollama have measured scores in [the eval](eval.md#measured-baselines). If
another provider returns an error, please open an issue.

**For one run,** set the key in the environment and pass `--provider`. A key alone does not choose a
provider, because a model receives your diffs and the key may be there for another tool.

**For every run,** put the key in linewhy's own config file, `~/.config/linewhy/.env`. If
`XDG_CONFIG_HOME` is set, linewhy uses that folder in place of `~/.config`. `linewhy --help` prints
the full path. [`.env.example`](../.env.example) shows all the settings.

Linewhy never reads the `.env` file of the repository you run it in.

## Using a model

`src/classify-model.ts`. Same signature, different kind of judgement.

```sh
linewhy src/http/retry.js:3 --classifier model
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

### Jev: probabilities in place of text

`src/jev.ts`. Jev answers typed questions and returns a probability for each
possible answer. It writes no text, so there is no JSON to repair and no reason
sentence to read.

Linewhy asks one question: **what did this commit do to the lines?** There are
ten answers. Six belong to the cosmetic side (layout, rename, move, comment,
syntax, appearance) and four to the semantic side (value, condition, logic, new
code). Linewhy adds up the probabilities of each side:

- **Cosmetic is 70% or more:** go past the commit.
- **Less than 70%:** stop. Going past the right commit loses the answer, and
  stopping too early does not.

The most probable answer on the winning side becomes the reason you see. That is
why the question has ten answers and not two: a plain "cosmetic or semantic?"
would give a number with no reason.

The 70% comes from the Jev documentation as a starting point. It has not been
tuned on the eval. To measure it, run
`LINEWHY_PROVIDER=jev npm run eval -- --classifier model` with your key.

### A second opinion

`src/classify-check.ts`. `--check <provider>`, or `LINEWHY_CHECK` in the config
file, asks a second provider about each commit that the first judge looked at.
They see the same evidence, and the second one is not told the first answer.

The first judge still decides. A disagreement is printed below the commit:

```
  ⚠ Jev disagrees and would look further back (91%) · only a name changed
```

The last lines count the agreement. If the second provider does not answer, that
is printed too, because a check that did not run must not look like one that
passed. `--model` names a model of the first provider; the second one always uses
its default. With `--json`, the result is in `.layers[].verdict.check`.

Nobody has measured yet how often the second opinion is right when the two
disagree, so do not read it as a correction.

### Why raw `fetch` and not an SDK

Most providers above speak the OpenAI-compatible `/chat/completions` shape.
Claude and Jev each need one small function more, and runtime dependencies stay
at zero.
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
linewhy: Groq rate-limited — waiting 60.0s, then attempt 2/3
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
linewhy: Groq token budget low (412 left, next call ~840) — pausing 2.3s for refill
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
linewhy src/http/retry.js:3 --classifier shadow
```

Runs both classifiers, answers with the model, and appends every disagreement
to `.linewhy/disagreements.jsonl`. Only `--classifier shadow` or `--log` writes this
file. `auto` shows disagreements but does not record them. They appear inline — the shape of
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

## Troubleshooting

**`linewhy: fatal: not a git repository`** — you are outside a repo, or `--repo`
points somewhere that is not one.

**`error: pathspec '…' did not match any file(s) known to git`** — the file is
untracked or the path is wrong. `linewhy` deliberately does not fall back to the
filesystem; a file git does not track has no history.

**`… has N lines at HEAD, asked for M`** — line numbers are validated against
HEAD, not your working tree. If you have uncommitted edits, your editor's line
numbers may have drifted from committed reality.

**`ERR_UNKNOWN_FILE_EXTENSION: Unknown file extension ".ts"`** — an older Node
picked up the command. There is no build step here; running from source depends
on Node's own type stripping, which needs 24 or newer. Check with
`node --version`, and if it disagrees with `mise.toml` your shell is not using
the pinned toolchain — `mise install && eval "$(mise activate zsh)"`.

**`linewhy: no such directory: …`** — `--repo`/`-C` points at a path that does
not exist. Node reports a bad working directory and a missing `git` binary with
the same `ENOENT`, so this message distinguishes them; if git really is
missing, it says that instead.

**Node runs but complains about the syntax** — you are on a Node older than 24.
Check `node -v`; if mise is not active in your shell, use `mise exec -- node`.

**No commits touch this line range** — usually a blank line or a lone `}`.
`git log -L` has nothing to trace. Try a range that includes real content.

**`a model needs a provider`** — no key was found. [Choose a provider](#choose-a-provider),
or use `--provider ollama`.

**Every layer says "fell back to heuristics"** — the model is failing on every
commit and the footer is telling you so rather than hiding it. Run one target
with `--classifier model` to see the underlying error, which is usually a bad
key, a model id the provider does not recognise, or a rate limit.

**`… returned 404`** — almost always the model id. They drift; check the
provider's model list and override with `--model` or `LINEWHY_MODEL`.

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
