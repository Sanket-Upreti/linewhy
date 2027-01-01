# How linewhy is tested

Linewhy makes a judgement, so passing tests are not enough. This page shows how that
judgement is scored, what the scores are, and which ideas failed.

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

## The sample repository

The fastest way to see a descent that actually peels something is the fixture —
a throwaway repo whose history has known layers:

```sh
./test/make-fixture.sh /tmp/linewhy-fixture
node src/cli.ts src/auth/session.js:3 -C /tmp/linewhy-fixture
```

For that target the fixture builds five commits (oldest first):

1. `Add session config` — introduces `refreshWindowMs: 30_000`
2. `fix: widen refresh window to 90s for clock-skewed clients` ← **the answer**
3. `Merge branch 'side' into main`
4. `refactor: move session config under src/auth` (a `git mv`)
5. `chore: run prettier across src/` (reindents everything)

`git blame` on line 3 returns commit 5. `linewhy` should return commit 2.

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

## The eval harness

```sh
./test/make-fixture.sh /tmp/linewhy-fixture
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
  ✗ private-repo-cursor-class     0/2   a1b2c3d (a cursor sweep across 24 files)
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
have not been re-measured against the larger set yet.

One of the eight, `private-repo-cursor-class`, came from a private repository and is
no longer in `test/cases.json`. Nothing got it right, so without it the scores are
heuristic 4/7, Groq 7/7, Gemini 7/7 and Ollama 6/7. **The heuristics score 8/12 on the
current set.**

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
to a consumer of that module it is not. linewhy asks what put a line in *this*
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

Cases live in `test/cases.json`. A case whose repo is missing is **skipped rather
than failed**. The fixture cases run anywhere. The five thread-mark cases need a
clone beside linewhy, at the commit they were written for:

```sh
git clone https://github.com/Sanket-Upreti/thread-mark.git ../thread-mark
cd ../thread-mark
git checkout "$(git log -1 --format=%H --grep='save threads in a repo')"
```

`LINEWHY_THREAD_MARK` points to a clone in another place.

The eval deliberately builds the model classifier **without** a heuristic
fallback. In the CLI, degrading is right; in an eval it would quietly score the
wrong classifier and report a number you cannot trust.

### Cases from repositories nobody wrote for the eval

Six of the first eight cases were fixtures built by `test/make-fixture.sh` to
fail in ways already understood, which is close to grading your own homework.
Five cases now come from [**thread-mark**](https://github.com/Sanket-Upreti/thread-mark),
a Slack-thread-to-markdown tool that then had 19
commits of ordinary history and no idea linewhy exists:

| case | traced line | answer |
| --- | --- | --- |
| `thread-mark-reindent-under-real-fix` | `client/converter.ts:29` | peel to *serve the converter and workspaces pages* |
| `thread-mark-extract-rename` | `convert/format.ts:19` | peel to *assemble a thread into a readable document* |
| `thread-mark-regex-tightened` | `client/markdown.ts:21` | **stop** at *tighten URL allow-listing* |
| `thread-mark-signature-under-layout-fix` | `client/dom.ts:19` | **stop** at *give the editor room* |
| `thread-mark-request-field` | `client/popup.ts:87` | **stop** at *let the popup choose its header preset* |

They were chosen by scanning every tracked line for one whose `git log -L`
history has two or more commits, then reading the diffs. **The ground truth was
written down before any classifier ran against them** — otherwise you are not
building an eval, you are recording what the tool already does.

Three of the five are stops, deliberately. The first eight cases were seven
peels to one stop, which quietly rewards any classifier that leans cosmetic; the
set is now eight to four. The heuristics score 4/5 on these new cases for exactly
that reason — they default to stopping — which is the imbalance being corrected,
not a sign the heuristics improved.

What the real repo offers that a fixture cannot is commits that are *both*
things at once. *"give the editor room"* re-indented one line of `converter.ts` while adding a
real callback eight lines above it, so the same commit must be peeled at one
line and stopped at another. And its subject — *"give the editor room and keep
its direction control in reach"* — argues for cosmetic in both places.

### Testing without a key

`--provider mock` never touches the network and answers from the same evidence
the real prompt carries, so the pipeline, the parser and the harness can all be
exercised for free. `LINEWHY_MOCK` picks the failure to rehearse:

| Value | Rehearses |
| --- | --- |
| `normal` | plausible verdicts |
| `malformed` | prose instead of JSON — checks that the repair path repairs |
| `always-cosmetic` | never stopping — checks the depth cap holds |
| `always-semantic` | stopping instantly — checks disagreements record |
