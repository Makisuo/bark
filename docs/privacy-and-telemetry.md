# Usage data

A release sends anonymous usage data to [Maple](https://maple.dev) (`apps/shell/src/telemetry.ts`), under a
random id for the install kept in `telemetry.json`:

Nothing is sent until the user has chosen. A first launch asks on the onboarding's welcome, and what Bark
records until then (what the install runs on, its install or update, the launch, the commands used) is held,
at most two hundred events, and sent once the user goes on with sharing on, or dropped if they turned it
off; spans and logs from before then are not sent at all (`consent.ts`). The choice is kept in
`telemetry.json` as `asked`; a `telemetry.json` from before there was a question has none, and that
install keeps the choice it had. A first launch closed before it answers stays unasked, sends nothing, and
is not asked again: Settings ▸ Privacy answers it.

- **Usage events.** Which features are used (`action_used` from the menu or the UI, `command_used` for the
  sidebar's and Settings' controls), how the browser looks at launch (`app_launched`: counts of profiles,
  tabs by zone, folders and extensions, and where the address bar is), installs and updates, agents
  connecting, and a process crashing or being killed (`process_gone`: its kind, such as `Renderer` or
  `GPU`, and why, such as `crashed` or `oom`, never the page it showed). With them, on the install's person in Maple, what it runs on: Bark's, Electron's and
  Chromium's versions, the platform, the chip's architecture and the system's version. `usage.ts` decides what is sent, and never sends a page's address or title, a name, an
  extension's id or anything typed.
- **Spans and logs.** The shell's own spans (`Browser.startProfile`, `Arc.readLibrary`…) and its warnings
  and errors, with their stacks, so a failure on someone's Mac can be seen. An exception or rejection
  nothing caught is logged as an error too, the first 20 of a run (`failures.ts`). A failure to start is
  not sent: Bark says so in a dialog, writes what happened to `startup-error.log` in its logs folder
  (`~/Library/Logs/Bark` on a Mac) and quits, rather than running on with no window. Every string in them is
  scrubbed before it leaves (`scrub.ts`): Bark's own folders read `<userData>` and `<app>`, any other path
  where a user's things are reads `…`, an address keeps only its scheme (and its host when it is one of
  Bark's own), and IP addresses, failed hosts and emails are replaced. Attributes about the machine
  (host name, process) and a request's query and headers are left out. Metrics are not sent.

A native crash leaves a minidump in the profile's `Crashpad` folder (`crashReporter`, which uploads
nothing); only the `process_gone` event says one happened.

Settings ▸ Privacy ▸ Share anonymous usage turns all of it off at once, what is still waiting to be sent
included, and Privacy policy beside it opens the policy; a `telemetry.json` that cannot be read counts as
asked and off. Run as `electron .`, nothing is sent unless
`BARK_TELEMETRY=1`; `BARK_TELEMETRY=0` never sends.

Bark carries no Maple key. It posts to `events.barkbrowser.com`, a Cloudflare Worker (`apps/events`) that
takes only `POST` to `/v1/events`, `/v1/traces` and `/v1/logs`, caps each body at 1 MB as it reads it,
limits each address to 120 a minute, keeps no request logs and posts on to Maple's EU ingest with the key
it keeps as a secret. It forwards only what reads as Bark's (`apps/events/src/bark.ts`): events Bark sends,
from an install's random id, with only their own attributes, and spans and logs of the `bark` service. A
new event or attribute is named there too, or it never reaches Maple. `bun run deploy` there publishes it, and `bunx wrangler secret put MAPLE_INGEST_KEY`
sets the key. `BARK_EVENTS_URL` points Bark at another one, such as `bun run dev` there.
