# Swapping browser engines

Electron is Bark's production host. The in-memory host runs the same browser logic in tests.
Both use the same service contracts so a new host can be tested without changing tab or profile logic.

## Test a host

- `bun run check:engine` bundles the browser runtime, control server and in-memory host. It fails on
  a transitive import of Electron or its adapter. CI runs this check on Linux.
- `bun run test:once` checks delayed creation, failed creation, closure, crashes, history restoration,
  UI message isolation and private profile retirement without a native app.
- `bun run test:electron` runs the [smoke test](../apps/shell/src/engine/smoke.ts) with a fresh profile.
  It waits for both UI views, sends a command through the UI bridge, opens a tab, loads two local
  documents, reads the DOM, goes back, verifies script isolation and the sidebar title, then closes the
  tab. Electron also tests an unpacked extension and a private session's listener cleanup.

The reported time runs from host startup through the browsing checks. Builds and the additional
Electron checks are outside that measurement. A fresh Electron profile may wait for Widevine.
The test does not attempt protected playback.

## Add a host

Start with [the contracts](../packages/engine/src/Engine.ts) and
[the shared runtime](../apps/shell/src/runtime.ts). A development entry point supplies four services.

- `Engine` owns profile sessions, web pages, capabilities and optional automation. Map Bark's profile
  IDs to native storage inside the adapter. Release session handlers and preloads when its scope ends.
- `UiHost` loads Bark's built UI and handles its messages. Only the trusted main UI document receives
  the privileged bridge. Ordinary pages and subframes must never receive it.
- `WindowHost` owns native windows, view stacking, focus and layout.
- [`Desktop`](../packages/engine/src/Desktop.ts) supplies platform services such as paths and dialogs.

Compose them with `developmentBrowser(url).pipe(Layer.provideMerge(platform))`. The development
runtime supplies inactive updates and external links. Production provides those integrations in
[main.ts](../apps/shell/src/main.ts).

For an asynchronous host, see [the portable adapter](../apps/shell/src/engine/portable/platform.ts)
and its [in-memory transport](../apps/shell/src/engine/portable/memory.ts). Allocate a view ID immediately,
acknowledge it with `Ready` or `Failed`, and deliver events in order. The adapter buffers commands
until readiness and discards queued work on close. A native host in the same process can implement
the services directly, as Electron does.
