# Encrypted folder sync

Sync is off by default. Bark saves changes locally as usual, including while offline. To share them
between devices, choose a folder that reaches both devices, such as a folder in iCloud Drive. The
folder service handles delivery. Bark has no sync account or server.

## Connect two devices

1. On the first device, open **Settings → Profiles → Encrypted folder sync → Set up sync**.
   Use a unique passphrase of at least 12 characters. Save it in a password manager.
2. Select **Choose folder…** and pick a parent folder outside Bark's profile directory.
   Bark creates **Bark Sync** inside it. Wait for the first successful sync and let your folder
   service download the entire folder to the second device.
3. On the second device, select **Join existing sync**, enter the same passphrase and choose
   the **parent** folder containing **Bark Sync**. Both devices keep their pins. For matching
   identities, including the default profile, the folder's metadata and preferences win on join.
4. Bark checks at launch and every minute while a public profile is active. Use **Sync now** to
   exchange changes immediately. The timestamp shows when Bark last finished with the local
   folder. Your folder provider may still be uploading.

**Disconnect** removes this device's connection and protected key. It leaves local browsing data
and the encrypted folder in place. To move the folder, disconnect, let the folder finish moving,
then join from the new location. Anyone with the passphrase and folder can read and modify sync data.
To revoke access or replace a lost passphrase, set up a new folder from a trusted device with the
data you want to keep. Bark cannot recover a lost passphrase.

## What travels

- Public profile names, icons and theme selections, plus custom and imported themes.
- Pinned HTTP and HTTPS addresses (each tab's pinned page, not where it has gone since) and
  user-assigned names, ordinary nested folders, their order and collapsed state. Bark skips
  embedded usernames and passwords and common authentication parameters. Addresses and
  user-entered names can still contain sensitive information. Avoid pinning secret links on a
  connected device.
- Address bar position and whether Bark asks before quitting. Unsupported positions use the
  device's available layout.

Private profiles, Favorites, Today, page titles, favicons, history, snapshots, cookies, credentials,
site permissions, extensions, live feeds, boosts, mods, agent controls, telemetry choices and search
templates stay local. Sync never opens another device's pages in a running tab. A remote unpin or
changed address leaves the old page in Today, where normal archiving applies. Deleting a profile
detaches its copies on other devices so their tabs and sign-ins stay available locally.

## If sync pauses

Keep browsing. Check that the selected folder is accessible, fully downloaded and writable, and
that the login Keychain is unlocked and lets Bark use its **Bark Sync** item. Retry with **Sync now**. For a failed join, check the parent
folder and passphrase. For damaged files, restore a known good copy from your folder provider or
set up a fresh folder. Keep separate backups. An offline device can hold older encrypted records
until it reconnects, and a provider may retain prior versions.

## Storage and conflict handling

Each device atomically replaces its own encrypted `.bark` file. The `vault-v1` header holds a
random 16-byte salt and authenticated verifier. Node's scrypt derives a 256-bit key with N = 131072,
r = 8 and p = 1. AES-256-GCM uses a fresh 12-byte nonce and a 16-byte tag for each write, authenticating
the version, salt and file identity. File sizes, timestamps and random device identifiers are visible
to the folder provider. Every replica must authenticate and decode before Bark applies the merge.

The local `sync-v1` file holds an encrypted checkpoint and OS-protected connection details, including
the derived key. The passphrase is never saved by Bark. The connection details are sealed with AES-256-GCM
under a key of this Mac's own, which Bark makes in the login Keychain the first time (the **Bark Sync**
item) and which never leaves the native process (`syncProtect` in `apps/shell/native/macos/Desktop.swift`). A
connection made by the Electron build was sealed with its safeStorage key: disconnect and join again to use
it in the Rune app. Existing local browser files retain their usual format.
Never put the browser's data directory in the shared folder.

Bark assigns a UUID to each participating pin, so two pins with the same address remain distinct.
Each pass compares local values with the last applied checkpoint. Effect's `EventLog.writeMany`
records those edits as typed events. Profile metadata, theme selection, each theme, pin, folder,
position and preference have separate primary keys. Moves and renames can therefore merge independently.

Bark restores the local journal before recording offline edits. It imports the folder's entries with
`EventJournal.writeFromRemote`, which orders events by UUIDv7 entry ID, skips duplicates and reports
newer committed events for the same key. The greatest ID wins for that key. Device clocks can affect
the outcome of simultaneous edits. Deletion markers prevent stale copies from bringing back unchanged
items. Missing replicas do not imply deletion. Missing parents and cyclic moves place affected items
at the root.

Each exchange stages an in-memory Effect journal and retains the winning entry per key, including
deletions, in the encrypted checkpoint and replica. This keeps the journal durable across restarts
without a separate plaintext event database. Bark validates all entries before replay, saves local
browser state before advancing the checkpoint and retries failed uploads from that checkpoint.

The shell integration tests use temporary profile directories, an in-memory browser host and a
test key store. Run `bun run test:once apps/shell/src/sync apps/ui/src/SyncSettings.test.ts` from the repository root.
