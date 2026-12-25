# CLAUDE.md

See `README.md` for the layout and how to run the browser.

- Bun workspaces and Turborepo. Effect 4, at the version the root `effect` catalog pins; Effect UI from
  `pkg.pr.new`. Read `apps/ui/node_modules/@effect/ui/AGENTS.md` and its `ai-docs/` before writing UI code.
- The root `node_modules` has only the root's own tools: `effect` and `@effect/ui` are not there. Look
  under a workspace that depends on them, as in `apps/shell/node_modules/effect/src/Effect.ts`.
- The shell is zsh, which refuses a whole command when an unquoted glob in it matches nothing. Always quote
  a pattern meant for the program (`grep -r --include='*.ts'`), and list files with `git ls-files 'a/*/b'`
  or `find` when a path may not exist.
- To fix a bug, write its test first and run it before touching the code, to see it fail for the bug. Then
  fix it and run the test again. A UI bug's test is a Play test (`CONTRIBUTING.md`).
- Every `typecheck` runs `effect-tsgo tsrs`: Effect diagnostics at error or warning severity fail it.
  They are configured in `tsconfig.base.json`, which every package tsconfig extends.
- Lint is oxlint with the vendored anti-slop plugin and test-slop (`.oxlintrc.json`). A real I/O boundary
  that takes `unknown` says so with a `BOUNDARY:` comment and decodes with `@bark/protocol`.
- A double assertion (`x as unknown as T`), `JSON.parse(…) as T` or a widened known value fails lint
  without a `SAFETY:` comment before it or its statement, stating the invariant the compiler cannot check;
  the code gives every other cast one too. `SAFETY-FILE:` anywhere in a file excuses all its assertions, so
  keep it for files that are casts by nature. Module mocking (`vi.mock`) fails lint unless the file has a
  `TEST-SEAM:` comment saying why no real seam will do; prefer providing a test layer.
- Format with `bun run format` (oxfmt: tabs, no semicolons, 110 columns).
- Services are `Context.Service` with an explicit `Layer.effect` layer. Branch on literal unions with
  exhaustive `Match`, not `switch`.
- Agents run Bark only headless: never a visible window, the Dock or the person's focus. Run
  `bun run dev --smoke` for the smoke run, `bun run dev --headless` (or `bun run start --headless`) to
  start Bark, `bun run test:rune`, `bun run test:play` and `bun run bench:rune --offscreen`. A run from
  no terminal, as an agent's is, is headless anyway; `--headless` says so plainly. Headless
  (`BARK_HEADLESS=1`) means an accessory app that never activates, with every window ordered in at alpha
  0 and click-through, and input made in the process, never posted to the system or the pointer
  (`apps/shell/native/macos/Headless.swift`). Show a window only when asked: `--visible` (or
  `BARK_VISIBLE=1`), as in `bun run dev --smoke --visible`, is for a person who wants to watch.
  Working on one smoke check, run it alone: `bun run dev --smoke --only checkUndo` (`--times 5` repeats it),
  then the whole smoke run once it passes.
  Several smoke runs may share a checkout: each has its own profile and check site, and builds take turns.
