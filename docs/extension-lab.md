# Chrome extension compatibility lab

Run `bun run lab:extensions` from the repository root on macOS 15.4 or newer. It needs
Bun, Python 3.9+, Xcode, APFS for temporary copies, and a Chromium-enabled Rune development
build. The script builds Rune if the binary is missing. Rebuild with `bun run dev:rune --build-only`
first if you have changed native Chromium code. The run takes several minutes and uses several
GB of temporary space. It downloads and executes third-party extensions.

The [ranking snapshot](../apps/shell/scripts/extension-lab/top100.json) fixes the first 100
entries in [Extmap’s December 15, 2026 ranking](https://www.extmap.com/most-popular-chrome-extensions)
by published Chrome Web Store user count. Reruns fetch the versions currently offered for Bark’s
Chrome version. Each result includes a package version and SHA-256 digest so changes can be
distinguished from engine regressions. Unavailable downloads keep their ranks.

The runner writes a searchable HTML report, CSV and detailed JSON evidence to
`apps/shell/dist/extension-lab/<timestamp>/`. Run the offline regression tests with
`cd apps/shell/scripts/extension-lab && python3 -B -m unittest -v test_lab.py`.

Run `bun run lab:extensions --test-only` for the offline checks and synthetic extensions in
real WebKit and Chromium. This skips fetching and executing Store extensions. It includes
a native alarm delivery check that takes at least 30 seconds.

## Worker startup and service APIs, December 16

The [results for all 100 packages](extension-lab-2026-12-16-services.csv) use the same
package digests as the previous run. Chromium started all 99 workers, unmodified WebKit
started 65, the previous adapter started 86 and this trial started 99. The remaining
package declared no service worker. **All 34 additional starts repeated in fresh processes.**
All 99 adapted contexts unloaded. A popup probe for NordPass timed out and succeeded on
retry. The report retains the first failure. IE Tab's Chromium process exited during the
warm check after its worker started.

**Worker startup measures only one step.** The trial observed a popup for 49 of 63
packages that declare one. A rendered popup doesn't establish that an extension can sign
in, reach a companion app, filter requests or complete a user workflow. The production
WebKit list remains Dark Reader and uBlock Origin Lite.

### What changed

- **Browser identity.** Bark now gives extension contexts the same WebKit version and
  Safari product token as its tabs through the native controller configuration. In
  isolation this resolved Bitwarden's failure to identify its browser. The unmodified
  WebKit baseline still uses the system default. No Bitwarden account or vault was used.
  WebKit sends that agent to a new worker context in a separate message, which the first
  worker can start before. About 1 start in 100 under load keeps WebKit's default agent
  for that worker's lifetime, and no public API orders the two.
- **Native alarms.** A worker that copies `chrome.alarms` loses WebKit's inherited
  methods and event. The adapter exposes an enumerable copy with methods bound to
  the native scheduler. Keeping WebKit's `browser` object intact is necessary for
  actual alarm delivery. The test schedules two alarms, cancels one and waits for
  the other to reach the worker.
- **Isolated services.** The trial supplies a signed-out identity, redirect URLs,
  read-only privacy settings and an empty tab group list for declared permissions.
  Three workers read account data, three built redirect URLs and three read privacy
  settings. There is no OAuth login, system preference change or real tab grouping.
- **Events.** Workers can subscribe to printer, cloud messaging, debugger and user
  script events. Seventeen workers acknowledged the test cycle and eight received
  a sample event. No printer jobs, remote messages, debugger sessions or user
  scripts run through these fixtures.
- **Companion apps.** Lightspeed Insight Agent and Госплагин stalled while opening
  loopback WebSockets. The trial reports a connection failure to the worker without
  contacting a local service. Both started, with no evidence of companion app support.

Only the native browser identity change applies to Bark. The other changes run on
disposable worker copies. The CSV separates missing measurements from zeros, and
`trial_retry` records probe failures separately from worker failures.

### What still fails

Diagnostics caught errors after startup in AdBlock, Adblock Plus, Lightspeed Insight
Agent, iCloud Passwords and Phantom. With a page open, Online Security also reported
an error reading icons. Lightspeed needs a managed entitlement and Phantom tried to
open a tab the probe doesn't implement. The two traces use independent profiles.

The fixture reached the server on every cold WebKit trial and all five serial
15-second checks. In a separate run with the original packages, Bark's native WebKit
identity and no worker adapter, uBlock Origin Lite first blocked the script at the
62-second sample and AdGuard at the 93-second sample. Both allowed the preceding
sample. Those times are observations on a busy machine, not a startup deadline.
The control script still loaded. The published CSV retains the 15-second results.

## Management and downloads, December 16

The [100-extension rerun](extension-lab-2026-12-16-management-downloads.csv) used fresh downloads
with the same hashes as the proxy and offscreen run. Chromium observed all 99 workers.
Unmodified WebKit started 65, the previous adapter started 82 and this trial started 86.
One package had no worker. The trial retained all 82 previous starts. All 21 gains over
unmodified WebKit repeated in fresh processes.

| New worker                               | Observation during the trial                                        |
| ---------------------------------------- | ------------------------------------------------------------------- |
| Xunlei Download Assistant (迅雷下载助手) | Received a filename request for the virtual download.               |
| iCloud Bookmarks                         | Read its own metadata without requesting the management permission. |
| Video Download Helper                    | Received three events for the virtual download.                     |
| Microsoft Bing Search with Rewards       | Read its own metadata and received a management event.              |

### Extension management

The adapter reports the extension's own metadata and constants even without `management`.
The [Chrome management reference](https://developer.chrome.com/docs/extensions/reference/api/management)
documents the exception for `getSelf()`. A synthetic worker compared its metadata and enum
values with Bark's Chromium engine. The adapter reports the unpacked installation as
`development` and excludes permissions added by the diagnostic harness.

Eleven workers read their own metadata. Keepa's API probe timed out, so its count is unknown.
Workers requiring `management` can also call `get` and `getAll` on an isolated catalog.
The extension under test is the only entry until the probe simulates installing, disabling,
enabling and removing a second entry. Five workers acknowledged the cycle, three had listeners
for at least one transition and one read the catalog. The probe cannot enumerate or change extensions in a personal profile.

### Virtual downloads

The lab sends a virtual text file through creation, filename selection, state changes and history
removal after the page and popup checks. The report separates these events from extension calls
to `downloads.download` and `downloads.search`. Thirteen workers acknowledged the cycle.
Three received events, including Malwarebytes Browser Guard. Its file was still in progress when
the lab cleared the fixture. The other twelve reached completion. No worker called `download`
or `search` during the observation window.

Synthetic tests cover callback and promise calls, asynchronous filename suggestions, a stalled
listener, invalid paths, queries, pause, resume, cancellation, virtual file removal and history
erasure. The adapter accepts small plain-text data URLs and keeps metadata for up to 100 items per
worker. It never fetches a remote file, opens a system dialog or touches the user's download
history or files. See the [Chrome downloads reference](https://developer.chrome.com/docs/extensions/reference/api/downloads)
for the full API. Both adapters run only on disposable worker copies.

### Remaining limits

The four new workers showed no exception during either diagnostic window. This does not
verify end-to-end workflows such as bookmark sync. Eleven workers still raised errors and
two timed out. Mobility Print advanced to a missing printer provider event. Online Security
advanced to an alarm listener error. Neither counts as a new start. IE Tab's Chromium process
again exited during the warm check after its worker had been observed.

No adapted worker blocked the initial test request. uBlock Origin Lite and AdGuard blocked
it at eight seconds and in fresh 15-second checks. The production allowlist is unchanged.

## Proxy settings and offscreen documents, December 16

The [100-extension rerun](extension-lab-2026-12-16-proxy-offscreen.csv) used the same package hashes
as the managed storage run. Chromium observed all 99 workers. Unmodified WebKit started 65, the
previous adapter started 79 and this trial started 82. The remaining extension had no worker.
All 79 previous starts held. All 17 gains over unmodified WebKit repeated in fresh processes.

| New worker      | Proxy activity                     | Popup content |
| --------------- | ---------------------------------- | ------------- |
| 1clickVPN       | No settings calls recorded         | Yes           |
| Browsec VPN     | One read and 16 simulated writes   | No            |
| Urban VPN Proxy | Two reads and two simulated writes | Yes           |

All three previously stopped at missing proxy APIs. NordVPN already started, but later failed
on proxy settings. That error disappeared from both diagnostics. Its worker read the settings
once, wrote twice and opened an offscreen document. A separate Urban VPN test with a live fixture
caught later errors accessing filter lists. Worker startup alone cannot establish VPN functionality.

### Proxy settings

Only workers requiring `proxy` get simulated settings. Six reported the API and three used it.
The adapter models regular-profile `get`, `set`, `clear`, level of control and change events
in worker memory. It accepts proxy error listeners. It does not generate network errors, evaluate
PAC scripts, read the system configuration or route traffic. The fixture retains control of network
access. The report stores call counts and omits configuration values.

### Offscreen documents

The lab adds `nativeMessaging` to disposable copies requiring `offscreen` for a probe-only
document handler. No external host is launched. The handler validates the extension origin and
file location, loads one bundled HTML page in a hidden WebKit view, and discards it on close or
unload. The page exposes the runtime API. A per-document channel relays worker messages to this
view because WebKit does not deliver them there. Page-to-worker messages use native WebKit.
Synthetic tests verify both directions, DOM access, duplicate creation, close and reopen,
context lookup and rejection of missing or external pages.

Twenty-five workers reported the API. Keepa's API probe timed out. Nine extensions requested
a document and eight had both a completed page and runtime access. They were Google Translate,
Kami, NordVPN, Zotero Connector, Volume Master, IE Tab, Google Input Tools and ColorZilla.
MetaMask's HTML finished loading in a longer repeat, but the page no longer exposed
`chrome.runtime` at the readiness check. None of the eight issued an explicit close before
teardown.

The trial supports offscreen-only context discovery and short message replies. It omits iframe
navigation, media capture, audio lifetime management and a relay for long-lived ports. Tests run
on disposable copies. Bark's production allowlist is unchanged.

### Other checks

No adapted extension blocked the test request at eight seconds in the concurrent run. In fresh,
serial 15-second checks, uBlock Origin Lite and AdGuard blocked it. IE Tab's Chromium process
exited again during the warm check after the worker had started.

## Managed storage and idle events, December 16

The [100-extension rerun](extension-lab-2026-12-16-managed-idle.csv) used fresh downloads and
ran both adapters against the same package hashes. Only vidIQ changed version since the filtering
run. One package had no service worker. Chromium observed all 99 workers and unmodified WebKit
started 65. The new adapter started 79, retaining all 76 starts from the previous adapter.
All 14 gains over unmodified WebKit repeated in fresh processes.

| New worker                 | What the lab observed                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------- |
| AdBlock                    | Four policy reads. A missing main frame error appeared only with a blank tab. The test ad still loaded. |
| ClassLink OneClick         | The listener received idle, locked and active in order.                                                 |
| LearnPlatform for Students | The listener received the same three transitions. The popup showed no content.                          |

### What the lab simulates

- **Managed storage.** Workers requiring `storage` get an empty, read-only `storage.managed`
  area when WebKit lacks one. Reads support callbacks, promises, defaults and key lists. Writes
  reject. Failed callbacks receive no value because WebKit owns `runtime.lastError`. Only synthetic
  tests supply policy snapshots to check additions, changes and removals through both change
  events. The lab reads no enterprise policies. Of 69 workers reporting the area, eight made
  24 reads in total. Keepa's API probe timed out, so its status is unknown. The earlier 1Password
  managed-storage error disappeared from both traces. It read twice and its popup remained empty.
- **Idle events.** Workers requiring `idle` can set a detection interval, query state and subscribe
  to changes. The lab sends simulated elapsed time and lock state from an extension-owned document.
  It never monitors the user's activity. All eight eligible workers that started acknowledged the
  cycle. Two had listeners during the transitions. The repeated idle sample caused no duplicate
  events. No worker queried the idle state during this run.

### Limits of the results

No adapted worker blocked the first test request. uBlock Origin Lite blocked it after eight
seconds. None of the five candidates blocked it in the 15-second pass while other probes ran.
In a separate 15-second repeat with no concurrent probes, uBlock Origin Lite and AdGuard blocked
it. The CSV retains the first pass. IE Tab's Chromium process again exited during the warm check,
after its worker was observed.

The adapter runs only on disposable worker copies. The interactive report separates startup,
popup content, policy reads and idle listener activity. These results leave Bark's production
allowlist unchanged.

## Request filtering and notifications, December 16

The [100-extension rerun](extension-lab-2026-12-16-filtering.csv) used the same package hashes as
the first worker trial. The lab reran the previous adapter on those downloads as a control.
Chromium observed 99 worker targets. Unmodified WebKit started 65 workers, the previous adapter
started 73 and this trial started 76. The other package had no worker. All 73 previous starts
were retained. The three additional starts repeated in fresh processes.

| Additional worker | What happened after startup                                    |
| ----------------- | -------------------------------------------------------------- |
| WPS PDF           | No exception captured during either diagnostic window          |
| 1Password         | The worker reached an unavailable managed-storage change event |
| NordVPN           | The worker reached an unavailable proxy settings API           |

### What the adapter does

- **Request filters.** WebKit gets the original registration first. If it explicitly rejects a
  WebSocket match pattern or an unsupported resource type (`webbundle` or `webtransport`), the
  adapter retries with just that alternative removed. It preserves other filter fields, options
  and listener identity. It propagates the error if removal would empty the list. This provides
  partial coverage. It doesn't intercept the omitted traffic or implement blocking listeners.
- **Network rules.** The adapter binds `isRegexSupported` to WebKit's declarative network request
  API so passing it as a callback still returns WebKit's answer. A synthetic worker verified a
  supported and an invalid regex. Another used that result to install a dynamic blocking rule.
  The blocked script failed without reaching the server while the control script loaded.
- **Notifications.** Workers requiring `notifications` get an isolated in-memory inbox if the
  native namespace is missing. Optional permission alone does not qualify. The lab supplies
  a simulated grant, never requests macOS authorization and never displays an OS alert. The
  inbox holds up to 100 items until the worker stops. Tests cover create, update, list, clear,
  clicks, buttons, dismissal and denial. Promise calls reject on errors. Failed callbacks receive
  no value because WebKit controls `runtime.lastError`. No notification contents enter the report.
  Seventeen workers reported an inbox. None posted a notification during the automated run.

### Reading the results

The report separates worker startup, traces and actual request blocking. All 11 additional
starts over unmodified WebKit were traced both with a blank tab and with the fixture already
open. DuckDuckGo's regex error disappeared. Adblock Plus registered four narrower filters and
reported a missing main frame only with a blank tab. AdBlock reached a missing idle event.

A single URL is a limited blocking test. uBlock Origin Lite and AdGuard both allowed the first
request. The adapted run blocked it in uBlock Origin Lite after eight seconds. AdGuard blocked
it in an isolated repeat and in the fresh 15-second check. The earlier, busier run missed both
blocks at eight seconds, including on unmodified WebKit. IE Tab's Chromium process again exited
during the warm check. Its worker result was recorded before that failure.

The 15-second check runs serially for candidates with a failed test request in any warm pass.
The HTML and CSV keep it separate from the eight-second observation. A previous-adapter
comparison is included when matching records are present under `webkit-control` in the work
directory. Each case must have the same store ID and SHA-256 digest. The adapter runs on
disposable lab copies only. These observations leave Bark's production allowlist unchanged.

## WebKit worker trial, December 16

The [paired results](extension-lab-2026-12-16-worker-trial.csv) compare unmodified Chromium,
unmodified WebKit and the WebKit adapter across the same downloads. Adobe Acrobat and Stands
updated since the previous snapshot. All 100 signed downloads loaded. One had no worker.

| Worker observation                            |   Count |
| --------------------------------------------- | ------: |
| Chromium worker target observed               | 99 / 99 |
| WebKit startup completed on original files    | 65 / 99 |
| WebKit startup completed with the adapter     | 73 / 99 |
| Original WebKit successes lost                |  0 / 65 |
| Additional starts repeated in a fresh process |   8 / 8 |

A separate diagnostic copy watched for exceptions and rejected promises for 1.5 seconds after
startup. Six additional workers started without a captured exception in that window. They were
Adblock for Youtube, Teleparty, NordPass, TouchEn, React Developer Tools and Tag Assistant.
Two other workers started and then rejected promises. Adblock Plus tried to register a
WebSocket URL filter WebKit rejected. DuckDuckGo's AMP rule generator received no usable result
from its regular-expression support check. Neither worker startup nor an uneventful trace
establishes that a feature works.

The 26 remaining failures include AdBlock, whose filter listed the unsupported `webbundle`
resource type, Urban VPN, which needed `chrome.proxy`, and iCloud Passwords, which reached
`chrome.privacy.services`. Sider still needs user-script messaging. IE Tab's Chromium process
exited during the later network-rule check on repeat runs. Its worker was already observed,
and its warm blocking result is unknown.

### How the trial works

- The [worker adapter](../apps/shell/scripts/extension-lab/worker-compat.js) runs only on temporary
  WebKit copies. It leaves installed packages, manifest permissions and the browser allowlist alone.
  The original and adapted runs use separate profiles. Only diagnostics add the local trace sink.
- The adapter supplies 86 constant values in 20 enum groups for scripting, runtime, web request
  and declarative network rules. It preserves native properties and missing namespaces. A synthetic
  extension compares the worker values against Bark's Chromium runtime on every lab run.
- Unfiltered navigation listeners use WebKit's tab events and committed document IDs. The probe
  exercises same-document URL changes, fragments, openers and replacement using real WebKit tabs.
  Coverage is limited to visible top-level URLs. Changes that keep the same URL, subframes and
  filtered subscriptions are unsupported. A hash-only change is classified as a fragment.
  WebKit batches a tab's changes into one `tabs.onUpdated` and reads the URL when it fires,
  about 25 ms later or more on a busy main thread. URL changes inside one batch arrive as one
  event for the last URL.
- An extension-origin document delivers a suspension signal before teardown and a simulated update
  in the integration test. The test verifies callbacks, duplicate registration and removal.
  `trial_suspended` marks acknowledgement by the adapter. It does not measure asynchronous cleanup
  or OS suspension. Bark has no live update feed for this trial.
- Trial diagnostics and the fresh startup retest have separate CSV columns. Filter the HTML report
  by additional starts or subsequent errors. No result automatically enables an extension.

## December 16, 2026 run

[All 100 results](extension-lab-2026-12-16.csv) were collected on macOS 26.7.3, Apple silicon,
with Bark's CEF 158 development build and a standalone WebKit host. All 100 signed downloads
passed Bark's CRX and ID checks. All were Manifest V3. Both engines loaded all 100 packages.
Save to Pinterest's first Chromium process exited during the warm check. A fresh run completed
and the CSV records the retry.

| Observation                                 | Chromium |  WebKit |
| ------------------------------------------- | -------: | ------: |
| Background worker started                   |  99 / 99 | 65 / 99 |
| Default popup showed content                |  56 / 63 | 46 / 63 |
| Local storage round trip                    |  89 / 89 | 86 / 89 |
| Declared script marker on the local page    |  60 / 78 | 52 / 78 |
| Script API returned the page's unique token |  59 / 67 | 58 / 67 |

The denominator counts packages declaring each feature. A blank CSV cell means the probe
didn't apply. `unknown` means the lab couldn't establish an outcome, for example when it
couldn't identify the test tab. No WebKit storage write was observed failing. Three extension
documents timed out before the storage check. A missing marker can be correct for a script
that runs only on specific sites.

### Follow-up on the same packages

The [follow-up CSV](extension-lab-2026-12-16-followup.csv) pairs a new WebKit run with the
original Chromium measurements. All 100 IDs and package digests matched. Every WebKit context unloaded.

Bark's install prompt already lists sites named by declarative content scripts. The WebKit host
had only granted explicit host permissions. Sharing the corrected policy with the probe recovered all
eight missing markers, including Google Translate, DeepL and Google Dictionary. Both engines now
show the same 60 markers among the 78 packages declaring JavaScript groups. The other 18 skipped the
fixture in both engines. Script API successes also rose from 58 to 60 out of 67 in WebKit. These
tests don't establish whether a translation or dictionary lookup succeeds.

### Why 34 workers still failed

All 34 failed again in a fresh process with a 12-second deadline. Sixteen displayed popup content
despite the failure. The diagnostic pass captured 32 first exceptions, listed with their source
locations in the follow-up CSV. The table groups them by the first failure observed on this OS.
It includes the findings from inspecting the source at the reported location for minified errors.

| First failure                        | Count | Examples                                                                                                          |
| ------------------------------------ | ----: | ----------------------------------------------------------------------------------------------------------------- |
| Missing API namespace                |    19 | Management (4), notifications (3), proxy (3), downloads (2), identity (2), idle (2), tab groups, GCM and debugger |
| Missing event on an available API    |     7 | Runtime update or user-script events (4), web navigation events (3)                                               |
| Missing constants                    |     5 | AdBlock, Adblock Plus, Adblock for YouTube, DuckDuckGo and React Developer Tools                                  |
| Browser detection                    |     1 | Bitwarden received a null device type                                                                             |
| Timeout without a captured exception |     2 | Lightspeed Insight and Госплагин                                                                                  |

Additional experiments changed one condition at a time in disposable copies. None of the changes
below ship in Bark or count toward a successful worker start.

- A synthetic worker saw no `chrome.notifications` even with the permission granted. Withholding
  it in the lab cannot by itself explain the 1Password error.
- Supplying `scripting.ExecutionWorld` let the React Developer Tools worker start. Its DevTools
  panel and connection to a page remain untested. Supplying tab-group colors moved Claude to a
  missing `debugger.onEvent`. Changing the worker user agent to include a Chrome token moved
  Bitwarden to a notification error.
- Supplying the missing request type constant object moved AdBlock to `idle.onStateChanged`.
  Adblock Plus reported startup success and then rejected a promise at
  `webNavigation.onHistoryStateUpdated`. API constants alone won't restore these workflows.
- A catch around Lightspeed's entry code revealed a missing `runtime.onUpdateAvailable`.
  The other worker stopped at WebSocket construction and finished with an inert constructor.
  Its behavior with a real companion service remains unknown under the lab's network restrictions.

### What to test next

1. **Test individual workflows.** WebKit omitted at least one requested permission for 72
   extensions. Among those, 45 workers still started. The largest differences were `offscreen`
   (32), `identity` (18), `downloads` (16) and `sidePanel` (14). These counts overlap.
   An omitted permission is a lead to investigate. It does not establish a specific broken feature.
2. **Verify blocking independently.** Of the 36 packages declaring network rules or related
   permissions, five blocked the test URL after warmup in Chromium and two did in WebKit.
   uBlock Origin Lite and AdGuard blocked it in both engines after warmup. Both allowed the
   first WebKit request. Most extensions have no reason to block this particular URL.

## What the probes measure

- **Isolation.** Each case runs in a new process and temporary profile. A sandbox profile restricts
  outbound IP connections to the fixture and executable launches to the probe binary. WebKit also
  uses a nonpersistent website data store and the fixture as a proxy that never forwards traffic.
  Clean runs withhold clipboard, native messaging and notification permissions. The tests supply
  no credentials, approved external sites, or native hosts. Network-dependent functionality can
  behave differently in a real profile. Use a disposable machine for untrusted packages.
- **Loading.** The downloader uses Bark's signature verification, omits store metadata and sets
  the verified public key in the manifest. The baseline uses the same files in both engines.
  Chromium loads them through Rune's real extension keeper. The standalone Swift host directly
  loads WebKit contexts independently of Bark's production allowlist. It shares Bark's host grants and
  startup checks, with the API restrictions described above.
- **Workers.** Chromium checks for an extension service-worker target via the page's DevTools
  session. WebKit awaits background startup for about five seconds and records context errors.
  Unsuccessful WebKit workers get a fresh process with about twelve seconds. `error` means
  WebKit reported a failure. `timeout` means no success or explicit failure arrived by the deadline.
- **Popup and APIs.** Chromium opens the declared popup URL in an extension view. WebKit
  performs the native popup action. After 650 ms the lab checks the extension ID and looks for
  text or UI elements. It doesn't operate the popup. A separate extension document reads
  permission names, writes, reads and removes a random storage key, and looks for the exact
  fixture URL. Where permitted, a script reads a unique token from that page before the popup opens.
- **Automatic injection.** On a disposable copy the lab appends a marker file to each declared
  JavaScript content-script group, preserving worlds, frames and match rules. The original run
  repeated missed injections with a loopback grant. Current runs use Bark's production site
  policy throughout. A marker proves only that the group ran on this fixture.
- **Worker diagnostics.** A separate pass on failed workers adds error and rejection listeners
  to a temporary copy. A module imports the listener before other dependencies. A classic worker
  gets a prefix. The lab adjusts entry line numbers back to the original source. Only this copy
  gets native messaging to a bounded in-process log sink. The probe never forwards messages to
  a native application. The instrumentation can change extension behavior, so its diagnostics
  stay separate from the unmodified startup and retry results.
- **Page behavior.** The page has a text field, a neutral script and an ad-pattern
  `/pogoadkit.js` request. A block requires a successful control, a script error and no matching
  server hit. The warm check reloads at least eight seconds after load for rules-related packages.
  The lab also checks Dark Reader's document attribute and records DOM changes.

These are isolated feature checks. They don't certify sign-in, autofill, VPN routing, DevTools
integration, side panels, site-specific functionality, or complete extension compatibility.
They never change which packages Bark enables in WebKit.
