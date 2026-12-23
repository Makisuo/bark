# IndexedDB integration assessment

Bark can track which engine reports an IndexedDB database and ask that engine to clear it.
Keep live reads, writes and transaction scheduling in their current engine. For an experiment
with shared records, start with a separate Chromium build and a disposable profile.

## Chromium

Bark [pins CEF 160.1.0 with Chromium 160.0.8195.82](../chromium/cef-build.json).
The [patch series](../chromium/patches/series) is applied by
[the CEF build](../scripts/build-cef.sh). None of the current patches installs a database provider.
The following links use Chromium 158.0.8127.108, which this was assessed on.

- [BucketContext::InitBackingStore](https://github.com/chromium/chromium/blob/158.0.8127.108/content/browser/indexed_db/instance/bucket_context.cc#L1101-L1244)
  opens a store for a bucket. The SQLite and LevelDB paths make this the first place to try
  a third backend. Select the backend before opening or migrating files. Keep the existing
  bucket identity, including storage key, partition and private profile, throughout.
- [BackingStore](https://github.com/chromium/chromium/blob/158.0.8127.108/content/browser/indexed_db/instance/backing_store.h)
  is the contract for databases, transactions and cursors. A replacement needs schema versions,
  generators, indexes, key ordering, range reads and cursor behavior. An origin plus a key/value map
  cannot represent those operations.
- [Transaction commit](https://github.com/chromium/chromium/blob/158.0.8127.108/content/browser/indexed_db/instance/transaction.cc#L822-L954)
  can wait for external objects before the final commit. Publishing writes as requests arrive would
  expose aborted changes. Appending a separate log after commit can lose changes on a crash.
  Use an atomic outbox in the same transaction, or a recoverable sequence with an explicit rescan.
  Keep large values and blob handles out of the Rune message stream.
- [Blink value wrapping](https://github.com/chromium/chromium/blob/158.0.8127.108/third_party/blink/renderer/modules/indexeddb/idb_value_wrapping.cc#L84)
  uses engine serialization and can place large objects outside the main value. Even two engines
  using SQLite would need compatible value encodings, key semantics and blob ownership.

The [DevTools storage domain](https://chromedevtools.github.io/devtools-protocol/tot/Storage/)
can help detect changes and inspect storage usage. Those notifications do not supply a durable
stream of complete committed transactions. Bark's isolated script uses the standard
[database list](https://www.w3.org/TR/IndexedDB-3/#dom-idbfactory-databases) for presence only.
Neither path needs to open a site's database or participate in version changes.

## WebKit

The macOS adapter uses Apple's [WKWebsiteDataStore](https://developer.apple.com/documentation/webkit/wkwebsitedatastore).
Its public API supports profile selection, data records and deletion. It offers no custom
IndexedDB backend. Upstream WebKit has an internal
[IDBBackingStore](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/Modules/indexeddb/server/IDBBackingStore.h)
and a [network-process factory](https://github.com/WebKit/WebKit/blob/main/Source/WebKit/NetworkProcess/storage/IDBStorageManager.cpp#L309).
Using that interface requires a WebKit build under our control.
[WebKit serializes values before writing](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/Modules/indexeddb/IDBObjectStore.cpp#L293-L319)
through its own JavaScript engine. Test decoding across versions and engines before treating
any bytes as portable. A Chromium patch alone cannot give the system WebKit runtime access
to a shared store.

## Proposed experiment

1. Use a disposable profile behind a build flag. For the smallest prototype, signal a changed
   bucket after [successful write completion](https://github.com/chromium/chromium/blob/158.0.8127.108/content/browser/indexed_db/instance/transaction.cc#L915-L953).
   Let the Chromium adapter refresh that bucket’s metadata. A missed notification must be
   recoverable by a rescan. Record transaction outcome and object counts. Keep user values,
   URLs and database names out of diagnostics.
2. Run the IndexedDB web platform tests and check two tabs plus a worker for blocked upgrades,
   aborts, generated keys, unique constraints, version changes, blob lifetime and quota failures.
   Kill the process between commit phases and verify reopen and deletion.
3. Once observations are reliable, wrap the selected backing store and validate a durable
   commit log on a new bucket. Cover schema changes, range deletes, clear, database deletion
   and bucket eviction. Reject replay from before the last deletion, including after a crash.
4. Before allowing a second writer, put transaction ordering and version-change coordination
   behind a single authority shared by every participating process. Treat incompatible values
   as a reason to keep the entire database local. Never replace a live database with a partial export.
5. Require a second adapter to pass the same tests and reproduce the structured values before
   enabling any cross-engine writes. Preserve rollback by keeping production files separate.

This assessment is based on source and API inspection. Bark does not ship a new IndexedDB
backend or intercept page and worker database calls.
