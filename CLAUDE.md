# CLAUDE.md

See `README.md` for the layout and how to run the browser.

- Bun workspaces and Turborepo. Effect `4.1.6` (pinned in the root `effect` catalog); Effect UI from
  `pkg.pr.new`. Read `node_modules/@effect/ui/AGENTS.md` and its `ai-docs/` before writing UI code.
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
- The shell's preload runs sandboxed: it imports only `electron`, `@bark/protocol/channels` and what the
  build bundles. Keep Effect out of it.
