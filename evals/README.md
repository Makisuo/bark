# Evals

How well agents do in this repo with the instructions and tools it gives them. Each case recreates a mistake
agents kept making here, such as an unquoted glob zsh refuses or a fix without a Play test. All prompts and
seeded bugs are made up.

```sh
bun run evals --label base --ref main    # main's CLAUDE.md, tools and code
bun run evals --label mine               # the checkout's, uncommitted edits included
bun run evals --compare base,mine
```

Edit `CLAUDE.md`, `AGENTS.md` or a tool, run again under a new label, and compare. `--only <part of a name>`
runs some of the cases and `--runs` sets how often each is repeated. Runs go through Claude Code itself, on
the account it is signed in to, and use its allowance.

- `cases/` has the cases: a prompt, bugs to seed, and checks. `case.ts` has the checks they share, and the
  ones every case gets.
- `tune` cases guide changes. `hold` cases only judge them: do not write instructions to fit one.
- Results and transcripts go to `~/.cache/bark-evals`, outside the repo, since they can name private things.
  Never commit one.
- An agent works in a throwaway checkout with its own packages. Under macOS's `sandbox-exec` it can write
  nowhere else in `/Users` or `/Applications` but Claude Code's own state, and every start tests that first.
  `stand-in.sh` answers for programs that would open Bark, build Rust or reach GitHub.

macOS only.
