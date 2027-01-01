# linewhy

**`git blame` names the last commit that touched a line. linewhy finds the commit that decided it.**

![git blame names a linter change. linewhy names the 2014 IPv6 fix below it.](docs/demo.svg)

## What is it?

linewhy is a command-line tool for developers. It answers one question: **why is this line of code
here?**

You find a strange line and want to know the reason before you change it. `git blame` gives you the
last commit that touched the line, but that commit is often only a formatter, a linter or a bot. The
real reason is in an older commit.

linewhy goes back through the history of that line. It goes past the commits that changed only how
the line looks, and stops at the one that changed what it means.

The image above shows a real line from [express](https://github.com/expressjs/express):

```mermaid
flowchart TD
    L["The line as it is today"] --> A["<b>2026: switch to neostandard</b><br/>A linter replaced var with const"]
    A -->|"only the style changed, go past it"| B["<b>2014: Fix req.host for IPv6 literals</b><br/>The reason that the line exists"]
    B -.-> C["Older commits<br/>Not needed"]
    X(["git blame stops here"]) -.- A
    Y(["linewhy stops here"]) -.- B
```

**Use it when** you fix a bug in old code, review a change, or start work on a project that you do
not know.

## Install

You need [Node.js](https://nodejs.org) 22 or newer, and git 2.30 or newer.

```sh
npm install -g https://github.com/Sanket-Upreti/linewhy/releases/latest/download/linewhy.tgz
```

## Use it

Go to any git repository, then give a file and a line:

```sh
linewhy src/auth.ts:42        # one line
linewhy src/auth.ts:42-50     # a range
linewhy src/auth.ts:42 --json # for scripts
```

Linewhy reads the last **committed** version, so the line number must match that version.

Read the result from top to bottom. `○` is a commit that linewhy went past, with the reason.
`●  BEDROCK` is the answer.

## How it works

```mermaid
flowchart TD
    A["You run: linewhy file:line"] --> B["git lists the commits<br/>that changed this line"]
    B --> C["Look at the newest commit"]
    C --> D{"Did it change what<br/>the line means?"}
    D -->|"Yes"| E["BEDROCK<br/>Show this commit as the answer"]
    D -->|"No, only how it looks"| F["Go past it,<br/>and keep the reason"]
    F --> G{"Is there an<br/>older commit?"}
    G -->|"Yes"| H["Look at the next older commit"]
    H --> D
    G -->|"No"| I["Show the oldest commit<br/>The history ends here"]
```

linewhy looks at up to 12 commits for a line. Use `--depth` to change this.

### How it judges a commit

linewhy looks for signs on both sides. Each sign has a strength, and the stronger side wins.

```mermaid
flowchart TD
    L["<b>Signs that only the look changed</b><br/>Only the spaces changed<br/>A bot made the commit<br/>The message says format, lint or chore<br/>Only comments are new<br/>25 or more files changed"]
    M["<b>Signs that the meaning changed</b><br/>There is new code on the line<br/>The message says fix, feat or perf<br/>The line was deleted"]
    L --> S{"Which side<br/>is stronger?"}
    M --> S
    S -->|"look"| P["Go past the commit"]
    S -->|"meaning, or equal"| Q["Stop<br/>This is the answer"]
```

If the two sides are equal, linewhy stops. It is better to show a commit that may be wrong than to go
past the correct one. The [reference](docs/reference.md#the-heuristic-classifier) lists every sign
and its strength.

## Other ways to do this

- **git** can also skip commits, with
  [`--ignore-revs-file`](https://git-scm.com/docs/git-blame).
  Someone must first list those commits by hand. linewhy needs no list.
- **[whyblame](https://pypi.org/project/whyblame/)** (Python) and **why-cli** (Rust) have the same
  goal and more features, such as links to pull requests. linewhy is smaller and installs
  with npm. It compares text, so it works the same way for every programming language.

## What it can get wrong

With no setup, linewhy uses rules: the commit message, the size of the commit, and whether the text
of the line changed apart from spaces. These rules are fast, but they make mistakes:

- A commit that only renames a variable looks like a real change, so linewhy can stop too early.
- Vague commit messages give it less to work with.

Each answer shows its reason and a percentage. The percentage shows how much the rules agree with
each other. It is not the probability that the answer is correct.

On [12 test cases](docs/eval.md), many of them made to be difficult, the rules get 8 correct.

## Use an AI model (optional)

A model can understand changes that the rules cannot. On the first 8 test cases, the rules got 4
correct and the best models got 7.

Use your own key. Put it in `~/.config/linewhy/.env`, and linewhy uses it on every run:

```sh
OPENAI_API_KEY=your-key
```

| Provider | Key |
| --- | --- |
| OpenAI | `OPENAI_API_KEY` |
| Claude | `ANTHROPIC_API_KEY` |
| Google Gemini | `GEMINI_API_KEY` |
| Groq, Cerebras, Mistral, DeepSeek, xAI, OpenRouter | `GROQ_API_KEY`, `CEREBRAS_API_KEY`, and so on |
| [Jev](https://docs.typesafe.ai) | `TYPESAFE_API_KEY` |
| Ollama, on your computer | none, use `--provider ollama` |
| Any other service with an OpenAI-compatible API | `LINEWHY_BASE_URL`, `LINEWHY_API_KEY` and `LINEWHY_MODEL` |

If the key is already in your environment, name the provider: `linewhy src/auth.ts:42 --provider openai`.
The [reference](docs/reference.md#choose-a-provider) has the full list.

A model also gives you a second command, which explains the function around a line:

```sh
linewhy what src/auth.ts:42
```

### How Jev decides

Jev does not write text. It gives a probability to each answer in a list, so linewhy asks what kind
of change the commit made, and adds up the two sides. The numbers here are an example:

```mermaid
flowchart TD
    Q["What did this commit do to the line?"] --> L["<b>Only the look: 92%</b><br/>layout 81%<br/>name 8%<br/>moved, comment, syntax, style 3%"]
    Q --> M["<b>The meaning: 8%</b><br/>value 1%<br/>condition 2%<br/>logic 4%<br/>new code 1%"]
    L --> D{"Is the look<br/>70% or more?"}
    M --> D
    D -->|"Yes"| P["Go past the commit<br/>Reason: only the layout changed"]
    D -->|"No"| S["Stop<br/>This is the answer"]
```

Jev cannot explain code, so `linewhy what` needs one of the other providers.

### Get a second opinion

Jev can also check the answer of the rules or of another model:

```sh
linewhy src/auth.ts:42 --check jev                     # the rules decide, Jev checks
linewhy src/auth.ts:42 --provider claude --check jev   # Claude decides, Jev checks
```

```mermaid
flowchart TD
    C["One commit"] --> A["<b>First judge</b><br/>the rules, or the model you chose"]
    C --> J["<b>Second judge</b><br/>Jev, which does not see the first answer"]
    A --> S{"Same answer?"}
    J --> S
    S -->|"Yes"| Y["More reason to trust it"]
    S -->|"No"| N["⚠ Read this commit yourself"]
```

The first judge always decides. Two judges that agree can still both be wrong, so this is a sign and
not a proof. Any provider can be the second judge, and it receives your diffs too.

## Privacy

```mermaid
flowchart TD
    subgraph pc["Your computer"]
        G[("git history")] --> S["linewhy"]
        S --> R["Answer in your terminal"]
        S <-.->|"optional"| O["Ollama<br/>a local AI model"]
    end
    S <-.->|"only if you choose<br/>an online provider"| P["Online AI provider"]
```

- **By default, nothing leaves your computer.** linewhy runs only git and its own rules.

- **Linewhy does not use a key only because it finds one.** If `GROQ_API_KEY` is set for another
  tool, linewhy tells you, but does not use it until you choose a provider.
- **If you choose an online provider, it receives your code.** It gets commit messages, authors
  and diffs, or the function if you use `linewhy what`. Linewhy does not remove secrets from them.
- Linewhy does not collect usage data, and does not change your repository.

## Learn more

- [Reference](docs/reference.md): all options, the output, the rules and troubleshooting
- [How it works](WORKING.md): the design, and what turned out to be wrong
- [How it is tested](docs/eval.md): the scores and the test cases
- [Contributing](CONTRIBUTING.md): how to run it from source

**Found a wrong answer?** In a public repository, please
[open an issue](https://github.com/Sanket-Upreti/linewhy/issues) with the file, the line and the
commit you expected. Those cases are the best way to improve linewhy.

## License

[MIT](LICENSE)
