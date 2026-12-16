# Downloads

As in Arc, a download goes straight to Downloads, with no dialog, and into the bucket at the sidebar's
foot (`apps/shell/src/downloads.ts`), which remembers the last 100 in `downloads.json`. As in Safari and
Chrome, a finished file is marked as from the internet, so the system looks at it before it first runs:
the `com.apple.quarantine` attribute on macOS, which Gatekeeper reads, and the `Zone.Identifier` stream
on Windows (`apps/shell/src/quarantine.ts`). Electron marks nothing itself. A kind of file that runs code
(an installer, an app, a script or a shortcut: `.dmg`, `.pkg`, `.sh`, `.command`, `.exe`, `.msi` and the
like, but not archives) waits, paused, while Bark asks whether to keep it, Discard being the default, and
Bark asks again before it opens one. A download that waits for an answer (this one, or one from a tab an
agent drives) arrives as `Unconfirmed <id>.crdownload`, as Chrome's does, since a small file can arrive
whole before anyone answers: kept, it takes its own name; discarded, it is deleted.

Closing the tab a download came from, or the tab going to sleep, does not stop the download: on
Chromium the tab's browser stays open out of sight until the download ends.

A download that was cancelled or cut off (by a dropped connection, or by quitting) has Retry in the
bucket and in its menu, which downloads it again in the profile it came from and puts it back at the
top. Quitting with downloads in progress cancels them, so Bark asks first ("2 downloads are in progress.
Quit anyway?"), however the quit came: ⌘Q, the Dock, closing the window, logging out or Restart to
Update, and even when Settings says ⌘Q need not ask. Only a quit on a signal (`kill`, Ctrl+C) does not
ask.
