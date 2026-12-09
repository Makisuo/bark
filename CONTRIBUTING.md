# Contributing to Bark

Thanks for wanting to help. Bark is a Chromium browser in the spirit of Arc, built on Electron with its UI in
[Effect UI](https://github.com/Effect-TS/ui).

## Bugs and ideas

Report bugs and ask for features on [bark-releases](https://github.com/Makisuo/bark-releases/issues/new/choose),
where Bark's users do, or from Bark itself with Help ▸ Send Feedback…. Issues here are for the code: a
problem building Bark, a bug you have tracked down to a line, or a change you would like to discuss before
making it.

Found a security problem? Don't open an issue: report it privately, as [SECURITY.md](SECURITY.md) explains.

## Making a change

1. Read the [README](README.md) for the layout and how to run the browser, and [CLAUDE.md](CLAUDE.md) for the
   conventions the code follows (it is written for coding agents, but holds for people too). How each feature
   behaves is in [`docs/`](docs); change the doc with the behaviour.
2. For anything bigger than a fix, open an issue first so we can agree on the shape before you build it.
3. Before opening a pull request, run the checks CI runs:

    ```sh
    bun run typecheck
    bun run lint
    bun run format:check
    bun run test:once
    bun run knip
    ```

4. Keep a pull request to one change, and say in it what it changes for someone using Bark and how you tried
   it.

## License

Bark is [MIT licensed](LICENSE). By contributing, you agree that your contributions are licensed under the
same license.
