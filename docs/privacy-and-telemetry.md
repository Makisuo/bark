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
  sidebar's and Settings' controls), how the browser looks at launch (`app_launched`: counts of profiles, tabs
  by zone, folders and extensions, and where the address bar is), installs and updates, agents connecting, and
  a process crashing or being killed (`process_gone`: its kind, such as `Renderer` or `GPU`, and why, such as
  `crashed` or `oom`, never the page it showed). With them, on the install's person in Maple, what it runs on:
  Bark's, Chromium's and WebKit's versions, the platform, the chip's architecture and the system's version.
  `usage.ts` decides what is sent, and never sends a page's address or title, a name, an extension's id or
  anything typed.
- **Spans and logs.** The shell's own spans (`Browser.startProfile`, `Arc.readLibrary`…) and its warnings
  and errors, with their stacks, so a failure on someone's Mac can be seen. An exception or rejection
  nothing caught is logged as an error too, the first 20 of a run (`failures.ts`). A failure to start is
  not sent: Bark says so in a dialog, writes what happened to `startup-error.log` in its logs folder
  (`~/Library/Logs/Bark` on a Mac) and quits, rather than running on with no window. Every string in them is
  scrubbed before it leaves (`scrub.ts`): Bark's own folders read `<userData>` and `<app>`, any other path
  where a user's things are reads `[REDACTED:path]`, an address keeps only its scheme (and its host when it
  is one of Bark's own), and IP addresses, failed hosts, emails and extension IDs are replaced. Attributes
  about the machine
  (host name, process) and a request's query and headers are left out. Metrics are not sent.
- **Daily count (`app_active`).** Once a day, even when usage sharing is turned off, an install that has
  been asked sends `app_active` under a fresh random UUID made for that single event, carrying only
  `new_week` and `new_month` (`apps/shell/src/active.ts`). Nothing links one day's count to the next or to
  the install's id.

Ad and tracker blocking keeps page addresses and blocked request counts local. By default, Bark
downloads EasyList and EasyPrivacy from easylist.to. It contacts ublockorigin.github.io only for
uBlock lists you enable in Settings ▸ Privacy. List requests use HTTPS `GET` without cookies or an id.
No request Bark itself makes, to these hosts, GitHub, the Chrome Web Store or its own, carries a trace id
(`apps/shell/src/outside-http.ts`).
You can turn off all downloads and keep using the bundled domain list. See [Ad and tracker blocking](content-blocking.md).

Bark writes no crash dump of its own and uploads none: macOS keeps its report of a native crash in
`~/Library/Logs/DiagnosticReports`, and only the `process_gone` event says one happened.

Settings ▸ Privacy ▸ Share anonymous usage turns off usage events, spans and logs at once (what is still
waiting to be sent included), leaving only the daily count above; Privacy policy beside it opens the policy.
A `telemetry.json` that cannot be read counts as asked and off. Run from the workspace, nothing is sent unless
`BARK_TELEMETRY=1`; `BARK_TELEMETRY=0` turns everything off, including the daily count.

Bark carries no Maple key. It posts to `events.barkbrowser.com`, a Cloudflare Worker (`apps/events`) that
takes only `POST` to `/v1/events`, `/v1/traces` and `/v1/logs`, caps each body at 1 MB as it reads it,
limits each address to 120 a minute, keeps no request logs and posts on to Maple's EU ingest with the key
it keeps as a secret. It forwards only what reads as Bark's (`apps/events/src/bark.ts`): events Bark sends,
from an install's random id, with only their own attributes, and spans and logs of the `bark` service. A
new event or attribute is named there too, or it never reaches Maple. When Maple or GitHub cannot be
reached, or GitHub refuses a report, the Worker writes one line naming only the failure (`TypeError`) or
the status, which shows to someone watching `wrangler tail` and is not kept. `bun run deploy` there
publishes it, and `bunx wrangler secret put MAPLE_INGEST_KEY` sets the key. `BARK_EVENTS_URL` points Bark at another one, such as `bun run dev` there.
