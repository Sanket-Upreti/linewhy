# strata

**`git blame` names the last commit that touched a line. strata finds the commit that decided it.**

![git blame names a linter change. strata names the 2014 IPv6 fix below it.](docs/demo.svg)

This is a real line from [express](https://github.com/expressjs/express). `git blame` shows a
linter change that replaced `var` with `const`. That is not why the line is there. strata goes past
that commit and finds the one you want: a fix for IPv6 addresses.

It does this for formatter runs, lint sweeps, bulk changes and bot commits.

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
