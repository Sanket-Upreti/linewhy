# strata

**`git blame` names the last commit that touched a line. strata finds the commit that decided it.**

![git blame names a linter change. strata names the 2014 IPv6 fix below it.](docs/demo.svg)

## What is it?

strata is a command-line tool for developers. It answers one question: **why is this line of code
here?**

You find a strange line and want to know the reason before you change it. `git blame` gives you the
last commit that touched the line, but that commit is often only a formatter, a linter or a bot. The
real reason is in an older commit.

strata goes back through the history of that line. It goes past the commits that changed only how
the line looks, and stops at the one that changed what it means.

The image above shows a real line from [express](https://github.com/expressjs/express):

```mermaid
flowchart TD
    L["The line as it is today"] --> A["<b>2026: switch to neostandard</b><br/>A linter replaced var with const"]
    A -->|"only the style changed, go past it"| B["<b>2014: Fix req.host for IPv6 literals</b><br/>The reason that the line exists"]
    B -.-> C["Older commits<br/>Not needed"]
    X(["git blame stops here"]) -.- A
    Y(["strata stops here"]) -.- B
```

**Use it when** you fix a bug in old code, review a change, or start work on a project that you do
not know.

## Install

You need [Node.js](https://nodejs.org) 22 or newer, and git 2.30 or newer.

```sh
npm install -g https://github.com/Sanket-Upreti/strata/releases/latest/download/strata.tgz
```

## Use it

Go to any git repository, then give a file and a line:

```sh
strata why src/auth.ts:42        # one line
strata why src/auth.ts:42-50     # a range
strata why src/auth.ts:42 --json # for scripts
```

Strata reads the last **committed** version, so the line number must match that version.

Read the result from top to bottom. `○` is a commit that strata went past, with the reason.
`●  BEDROCK` is the answer.

## How it works

```mermaid
flowchart TD
    A["You run: strata why file:line"] --> B["git lists the commits<br/>that changed this line"]
    B --> C["Look at the newest commit"]
    C --> D{"Did it change what<br/>the line means?"}
    D -->|"Yes"| E["BEDROCK<br/>Show this commit as the answer"]
    D -->|"No, only how it looks"| F["Go past it,<br/>and keep the reason"]
    F --> G{"Is there an<br/>older commit?"}
    G -->|"Yes"| H["Look at the next older commit"]
    H --> D
    G -->|"No"| I["Show the oldest commit<br/>The history ends here"]
```

strata looks at up to 12 commits for a line. Use `--depth` to change this.

### How it judges a commit

strata looks for signs on both sides. Each sign has a strength, and the stronger side wins.

```mermaid
flowchart TD
    L["<b>Signs that only the look changed</b><br/>Only the spaces changed<br/>A bot made the commit<br/>The message says format, lint or chore<br/>Only comments are new<br/>25 or more files changed"]
    M["<b>Signs that the meaning changed</b><br/>There is new code on the line<br/>The message says fix, feat or perf<br/>The line was deleted"]
    L --> S{"Which side<br/>is stronger?"}
    M --> S
    S -->|"look"| P["Go past the commit"]
    S -->|"meaning, or equal"| Q["Stop<br/>This is the answer"]
```

If the two sides are equal, strata stops. It is better to show a commit that may be wrong than to go
past the correct one. The [reference](docs/reference.md#the-heuristic-classifier) lists every sign
and its strength.

## What it can get wrong

With no setup, strata uses rules: the commit message, the size of the commit, and whether the text
of the line changed apart from spaces. These rules are fast, but they make mistakes:

- A commit that only renames a variable looks like a real change, so strata can stop too early.
- Vague commit messages give it less to work with.

Each answer shows its reason and a percentage. The percentage shows how much the rules agree with
each other. It is not the probability that the answer is correct.

On [12 test cases](docs/eval.md), many of them made to be difficult, the rules get 8 correct.

## Use an AI model (optional)

A model can understand changes that the rules cannot. On the first 8 test cases, the rules got 4
correct and the best models got 7.

```sh
strata why src/auth.ts:42 --provider ollama   # runs on your computer
strata why src/auth.ts:42 --provider groq     # needs GROQ_API_KEY
```

A model also gives you a second command, which explains the function around a line:

```sh
strata what src/auth.ts:42 --provider groq
```

You can use Groq, Cerebras, Google AI Studio, OpenRouter or Ollama. The
[reference](docs/reference.md#choose-a-provider) shows how to set a key.

## Privacy

```mermaid
flowchart LR
    subgraph pc["Your computer"]
        direction LR
        G[("git history")] --> S["strata"]
        S --> R["Answer in your terminal"]
        S <-.->|"optional"| O["Ollama<br/>a local AI model"]
    end
    S <-.->|"only if you choose<br/>an online provider"| P["Online AI provider"]
```

- **By default, nothing leaves your computer.** `strata why` runs only git and its own rules.

- **Strata does not use a key only because it finds one.** If `GROQ_API_KEY` is set for another
  tool, strata tells you, but does not use it until you choose a provider.
- **If you choose an online provider, it receives your code.** `why` sends commit messages, authors
  and diffs. `what` sends the function. Strata does not remove secrets from them.
- Strata does not collect usage data, and does not change your repository.

## Learn more

- [Reference](docs/reference.md): all options, the output, the rules and troubleshooting
- [How it works](WORKING.md): the design, and what turned out to be wrong
- [How it is tested](docs/eval.md): the scores and the test cases
- [Contributing](CONTRIBUTING.md): how to run it from source

**Found a wrong answer?** In a public repository, please
[open an issue](https://github.com/Sanket-Upreti/strata/issues) with the file, the line and the
commit you expected. Those cases are the best way to improve strata.

## License

[MIT](LICENSE)
